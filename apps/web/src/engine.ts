/**
 * The engine, outside React.
 *
 * The event log and the per-step scene never enter a React store. Putting them
 * there would re-render the tree on every frame of playback. Components read
 * through `useSyncExternalStore` and pull what they need.
 */

import {
  Playback, SIMULATION_SCHEMA, Timeline, buildQuiz, createRng, describeEvent, digestOf, layout,
  parseCommand,
  sceneToStructure,
  type LayoutHint, type NodeId, type OperationError, type ParsedCommand,
  type PositionedScene, type Question, type SceneState, type SimEvent, type SimulationFile,
} from '@algoverse/core';
import {
  ZERO_STATS, addStats,
  type AlgorithmPlugin, type PluginInstance, type Statistics, type StructureGraph,
} from '@algoverse/plugin-sdk';
import { persistentSegmentTree } from '@algoverse/plugin-persistent-segment-tree';
import { persistentBit } from '@algoverse/plugin-persistent-bit';
import { fenwickRange } from '@algoverse/plugin-fenwick-range';
import { persistentTreap } from '@algoverse/plugin-persistent-treap';
import { persistentTrie } from '@algoverse/plugin-persistent-trie';
import { persistentBst } from '@algoverse/plugin-persistent-bst';
import { persistentAvl } from '@algoverse/plugin-persistent-avl';
import { persistentBtree } from '@algoverse/plugin-persistent-btree';
import { persistentRbt } from '@algoverse/plugin-persistent-rbt';
import { persistentSplay } from '@algoverse/plugin-persistent-splay';
import { persistentBplus } from '@algoverse/plugin-persistent-bplus';
import { directedGraph } from '@algoverse/plugin-directed-graph';
import { graph } from '@algoverse/plugin-graph';
import { eulerTour } from '@algoverse/plugin-euler-tour';
import { hld } from '@algoverse/plugin-hld';
import { kmp } from '@algoverse/plugin-kmp';
import { liChao } from '@algoverse/plugin-li-chao';
import { mst } from '@algoverse/plugin-mst';
import { bridges } from '@algoverse/plugin-bridges';
import { rabinKarp } from '@algoverse/plugin-rabin-karp';
import { linkCut } from '@algoverse/plugin-link-cut';
import { ahoCorasick } from '@algoverse/plugin-aho-corasick';
import { suffixAutomaton } from '@algoverse/plugin-suffix-automaton';
import { waveletTree } from '@algoverse/plugin-wavelet-tree';
import { mergeSortTree } from '@algoverse/plugin-merge-sort-tree';
import { suffixTree } from '@algoverse/plugin-suffix-tree';
import { shortestPath } from '@algoverse/plugin-shortest-path';
import { stack } from '@algoverse/plugin-stack';
import { heap } from '@algoverse/plugin-heap';
import { suffixArray } from '@algoverse/plugin-suffix-array';
import { zAlgorithm } from '@algoverse/plugin-z-algorithm';

export const PLUGINS: readonly AlgorithmPlugin[] = [persistentSegmentTree, persistentBit, fenwickRange, persistentTreap, persistentTrie, persistentBst, persistentAvl, persistentRbt, persistentBtree, persistentSplay, persistentBplus, graph, directedGraph, shortestPath, hld, eulerTour, linkCut, waveletTree, mergeSortTree, suffixArray, suffixAutomaton, suffixTree, liChao, kmp, zAlgorithm, rabinKarp, ahoCorasick, mst, bridges, heap, stack];

export interface HistoryEntry {
  readonly line: string;
  readonly ok: boolean;
  readonly text: string;
  readonly error: OperationError | null;
}

export interface View {
  /** What exists at this step. Positions come from the stable layout. */
  readonly scene: PositionedScene;
  /**
   * Every node that ever exists, at the same positions.
   *
   * Drawing this rather than `scene` is what lets a node leaving the structure
   * be animated: it stays in the document and is marked `off`, so the browser
   * has something to fade. Drawing only what is present means React unmounts
   * the element and there is nothing left to transition.
   */
  readonly canvas: PositionedScene;
  /** The nodes on the canvas that are not part of this step. */
  readonly off: readonly NodeId[];
  readonly state: SceneState;
  readonly visited: readonly NodeId[];
}

export class Session {
  readonly plugin: AlgorithmPlugin;
  readonly playback: Playback;

  #instance: PluginInstance;
  #timeline = new Timeline();
  #events: SimEvent[] = [];
  /** Parallel to timeline.marks: the command each operation ran. */
  #commands: ParsedCommand[] = [];
  #history: HistoryEntry[] = [];
  #stats: Statistics = ZERO_STATS;
  #hint: LayoutHint;
  #stable: PositionedScene;
  #version = 0;
  #listeners = new Set<() => void>();
  /** Commands that actually ran, in order - this is the save format. */
  #script: string[] = [];
  readonly #seed: number;

  constructor(plugin: AlgorithmPlugin, seed = 1) {
    this.plugin = plugin;
    this.#seed = seed;
    this.#instance = plugin.createInstance({ rng: createRng(seed) });
    this.#hint = this.#instance.getStructure().layout;
    this.#stable = layout(sceneToStructure(this.#timeline.stateAt(0), this.#hint));
    this.playback = new Playback(this.#timeline);
    this.playback.subscribe(() => this.#bump());
  }

  get layoutHint(): LayoutHint {
    return this.#hint;
  }

  get script(): readonly string[] {
    return this.#script;
  }

  get seed(): number {
    return this.#seed;
  }

  get history(): readonly HistoryEntry[] {
    return this.#history;
  }

  get stats(): Statistics {
    return this.#stats;
  }

  subscribe = (fn: () => void): (() => void) => {
    this.#listeners.add(fn);
    return () => {
      this.#listeners.delete(fn);
    };
  };

  /** Snapshot for useSyncExternalStore - a counter, not an object. */
  getVersion = (): number => this.#version;

  #bump(): void {
    this.#version += 1;
    for (const fn of this.#listeners) fn();
  }

  run(line: string): void {
    const trimmed = line.trim();
    if (trimmed === '') return;

    const parsed = parseCommand(trimmed, this.plugin.commands);
    if (!parsed.ok) {
      this.#history.push({ line: trimmed, ok: false, text: parsed.error.message, error: parsed.error });
      this.#bump();
      return;
    }

    const result = this.#instance.execute(parsed.command);
    this.#timeline.append(result.events, trimmed);
    if (result.events.length > 0) this.#commands.push(parsed.command);
    // Only successful commands are worth replaying; a rejected one changed
    // nothing, so putting it in the save would just reproduce the error.
    if (result.ok) this.#script.push(trimmed);
    this.#events.push(...result.events);
    this.#stats = addStats(this.#stats, result.statsDelta);
    this.#history.push(
      result.ok
        ? { line: trimmed, ok: true, text: JSON.stringify(result.value), error: null }
        : { line: trimmed, ok: false, text: result.error.message, error: result.error },
    );

    this.#relayout();
    this.playback.last();
    this.#bump();
  }

  /*
   * There is deliberately no `reset()` here.
   *
   * There was one, and it was a trap: it cleared the history, the script and
   * the statistics but left `playback` bound to the discarded timeline, so a
   * reset session reported itself empty while the canvas kept drawing the
   * structure it said it did not have. Nothing called it. Resetting is done by
   * building a new `Session`, which is one line at the call site and cannot be
   * half-done - see the `epoch` counter in `App.tsx`.
   */

  /**
   * Layout runs over every node that ever existed, not the current frame.
   * Per-frame layout would slide surviving nodes sideways whenever a
   * neighbour appeared.
   */
  #relayout(): void {
    const union = new Timeline();
    union.append(this.#events.filter((e) => e.kind !== 'NodeDeleted'));
    this.#stable = layout(sceneToStructure(union.stateAt(union.length), this.#hint));
  }

  view(): View {
    const state = this.playback.scene();
    const present = new Set<NodeId>(state.nodes.keys());
    const width = Math.max(this.#stable.width, 1);
    const height = Math.max(this.#stable.height, 1);
    return {
      state,
      scene: {
        nodes: this.#stable.nodes.filter((n) => present.has(n.node.id)),
        edges: this.#stable.edges.filter((e) => present.has(e.from) && present.has(e.to)),
        width,
        height,
      },
      canvas: { nodes: this.#stable.nodes, edges: this.#stable.edges, width, height },
      off: this.#stable.nodes.filter((n) => !present.has(n.node.id)).map((n) => n.node.id),
      visited: [...state.visits.keys()].filter((id) => present.has(id)),
    };
  }

  /** The structure as the plugin holds it now, which is what a challenge is judged against. */
  structure(): StructureGraph {
    return this.#instance.getStructure();
  }

  /**
   * Questions over everything run so far. `attempt` varies the wrong answers
   * between tries without making any one try unrepeatable.
   */
  quiz(limit: number, attempt = 0): Question[] {
    return buildQuiz(this.#timeline, createRng(this.#seed * 7919 + attempt), limit);
  }

  /** What the last event did, for the status line. */
  currentEvent(): SimEvent | undefined {
    return this.#timeline.eventAt(this.playback.step - 1);
  }

  /* ── Saving ──────────────────────────────────────────────────────── */

  toFile(): SimulationFile {
    return {
      schemaVersion: SIMULATION_SCHEMA,
      pluginId: this.plugin.meta.id,
      seed: this.#seed,
      commands: [...this.#script],
      digest: digestOf(this.#instance.serialize()),
    };
  }

  /**
   * Rebuild by replaying. The whole timeline comes back, so a loaded
   * simulation scrubs exactly like a fresh one.
   *
   * Returns a warning rather than failing when the replayed state disagrees
   * with the digest: the file is still the user's work, and refusing to open
   * it would be worse than opening it with a caveat.
   */
  static load(
    file: SimulationFile,
    plugins: readonly AlgorithmPlugin[],
  ): { session: Session; warning: string | null } | OperationError {
    const plugin = plugins.find((p) => p.meta.id === file.pluginId);
    if (plugin === undefined) {
      return {
        code: 'PARSE_ERROR',
        message: `This simulation needs the "${file.pluginId}" structure, which this build does not have.`,
        hint: `available: ${plugins.map((p) => p.meta.id).join(', ')}`,
      };
    }

    const session = new Session(plugin, file.seed);
    for (const line of file.commands) session.run(line);

    const rejected = session.history.filter((h) => !h.ok).length;
    if (rejected > 0) {
      return {
        session,
        warning: `${rejected} of ${file.commands.length} saved commands no longer run.`,
      };
    }
    if (file.digest !== null && digestOf(session.#instance.serialize()) !== file.digest) {
      return {
        session,
        warning: 'Replaying produced a different structure than when this was saved - '
          + 'the algorithm has changed since.',
      };
    }
    return { session, warning: null };
  }

  /**
   * Why the current step happened. The plugin's explainer gets the command
   * that caused the event, so it can cite the actual arguments; where it
   * declines, the generic description shows through.
   */
  explanation(): string {
    const step = this.playback.step;
    const event = this.#timeline.eventAt(step - 1);
    if (event === undefined) return 'Run a command to begin.';

    const marks = this.#timeline.marks;
    const which = marks.findIndex((m) => step <= m.index);
    const command = which === -1 ? null : this.#commands[which] ?? null;

    const own = this.plugin.explain?.(event, {
      after: this.playback.scene(),
      command,
      step,
    });
    return own ?? describeEvent(event);
  }
}
