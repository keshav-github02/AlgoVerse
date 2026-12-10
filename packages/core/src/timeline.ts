/**
 * Time travel.
 *
 * The event log is the only source of truth. Visual state at step N is
 * `fold(events[0..N])` through a pure reducer, so stepping backward is a
 * rewind-and-replay rather than an undo. Keyframes bound the replay cost.
 *
 * Nothing here knows what a segment tree is.
 */

export type NodeId = number & { readonly __brand: unique symbol };

export type SimEvent =
  /**
   * Carries everything needed to draw the node. The log has to be sufficient
   * on its own - if the picture needed to ask the plugin for anything, replay
   * would not be a faithful reconstruction.
   */
  | {
      readonly kind: 'NodeAllocated';
      readonly node: NodeId;
      readonly value: number;
      /** For a node holding several keys at once, such as a B-tree node. */
      readonly values?: readonly number[];
      readonly label: string;
      readonly role: string;
      /** Omit when the node sits at different depths in different versions. */
      readonly depth?: number;
      readonly slot: string;
      readonly origin: number;
      /**
       * Which set this node belongs to, where the plugin has one - a chain, a
       * component, a partition. Distinct from `origin`, which says *when* a
       * node was allocated; a group says *what it is part of*. Drawn as
       * colour, because a partition you cannot see is not a partition you can
       * reason about.
       */
      readonly group?: number;
      /**
       * Reading order along the layout axis, where the structure has one that
       * its pointers do not already give. An indexed structure needs it - a
       * Fenwick cell's place is its index, not where a walk happens to reach
       * it - and without it in the log the replayed picture is drawn in a
       * different order from the one the plugin reports.
       */
      readonly order?: number;
    }
  /**
   * A node's own fields changed, without the node being made again.
   *
   * `NodeAllocated` brings a node into being and clears its pointers, so it
   * cannot double as "this label is different now" - replaying it would make
   * the node forget everything it points at. Every field here is optional and
   * what is absent is unchanged, so a plugin says only what moved.
   *
   * `slot` and `origin` are deliberately not updatable. They say where a node
   * came from and what it was called when it arrived, and a node whose
   * provenance can change is a different node.
   *
   * This event exists because four structures wanted it independently. A
   * rolling hash changes its modulus and every window's value with it; a
   * link-cut tree keeps an aggregate on each splay node and rewrites it on
   * every rotation; an Aho-Corasick state stops being an ordinary state and
   * becomes the end of a word once the last word has been read; and a suffix
   * tree splits an edge, which changes what the surviving half spells. The
   * first three could be worked around - by redrawing, by not publishing the
   * field, by shaping the structure before drawing any of it - and the fourth
   * could not, which is what settled it.
   */
  | {
      readonly kind: 'NodeUpdated';
      readonly node: NodeId;
      readonly value?: number;
      readonly values?: readonly number[];
      readonly label?: string;
      readonly role?: string;
      readonly depth?: number;
      readonly group?: number;
      readonly order?: number;
    }
  | { readonly kind: 'NodeDeleted'; readonly node: NodeId }
  /** `to: null` clears the slot. Slots are plugin-defined names, not positions. */
  | {
      readonly kind: 'PointerSet';
      readonly from: NodeId;
      readonly slot: string;
      readonly to: NodeId | null;
      /**
       * `link` for a pointer that is not part of the hierarchy. Kept in the
       * log rather than derived when drawing, because a pointer the picture
       * shows and the log does not carry is a pointer replay cannot rebuild.
       */
      readonly pointer?: 'child' | 'link';
      /** What the edge is worth, where that means something. */
      readonly weight?: number;
      /**
       * Whether the pointer runs one way only. A tree edge does not need this:
       * position says which end is the parent. An edge between two vertices
       * side by side has no such cue, so it has to be drawn.
       */
      readonly directed?: boolean;
    }
  | { readonly kind: 'NodeReused'; readonly node: NodeId; readonly by: NodeId }
  | { readonly kind: 'NodeVisited'; readonly node: NodeId }
  /** Replaces the current entry points. */
  | { readonly kind: 'RootsSet'; readonly roots: readonly NodeId[] }
  /**
   * Appends to the version history. Only persistent structures emit this.
   *
   * `roots` is a list because a version is a set of entry points, not one node.
   * A Fenwick forest has several whenever its size is not a power of two.
   */
  | { readonly kind: 'VersionCommitted'; readonly version: number; readonly roots: readonly NodeId[] };

export interface ScenePointer {
  readonly to: NodeId;
  readonly kind: 'child' | 'link';
  readonly weight?: number;
  readonly directed?: boolean;
}

export interface SceneNode {
  readonly value: number;
  readonly values?: readonly number[];
  readonly label: string;
  readonly role: string;
  readonly depth?: number;
  readonly slot: string;
  readonly origin: number;
  readonly group?: number;
  readonly order?: number;
  /**
   * Everything this node points at, keyed by slot name.
   *
   * One map rather than one per property. Children and links began as separate
   * maps, and adding a weight would have made a third keyed the same way -
   * which is the point at which the shape is wrong rather than merely growing.
   */
  readonly pointers: ReadonlyMap<string, ScenePointer>;
}

export interface SceneState {
  readonly nodes: ReadonlyMap<NodeId, SceneNode>;
  readonly reuseCount: ReadonlyMap<NodeId, number>;
  /** Times each node was touched by a traversal - the measured cost of an operation. */
  readonly visits: ReadonlyMap<NodeId, number>;
  /** Where a renderer starts walking. Replaced wholesale, not accumulated. */
  readonly roots: readonly NodeId[];
  /** Committed versions, in order, each with its own entry points. */
  readonly versions: readonly (readonly NodeId[])[];
}

export const EMPTY_SCENE: SceneState = {
  nodes: new Map(),
  reuseCount: new Map(),
  visits: new Map(),
  roots: [],
  versions: [],
};

/** Pure. Same (state, event) always yields the same next state. */
export function reduce(s: SceneState, e: SimEvent): SceneState {
  switch (e.kind) {
    case 'NodeAllocated': {
      const nodes = new Map(s.nodes);
      nodes.set(e.node, {
        value: e.value, label: e.label, role: e.role,
        slot: e.slot, origin: e.origin,
        ...(e.values === undefined ? {} : { values: e.values }),
        ...(e.depth === undefined ? {} : { depth: e.depth }),
        ...(e.group === undefined ? {} : { group: e.group }),
        ...(e.order === undefined ? {} : { order: e.order }),
        pointers: new Map(),
      });
      return { ...s, nodes };
    }
    case 'NodeUpdated': {
      const node = s.nodes.get(e.node);
      // Updating something that is not there is ignored rather than fatal, the
      // same way deleting it is: replay of a partial log has to be possible.
      if (node === undefined) return s;
      const nodes = new Map(s.nodes);
      // The spread keeps the pointers, which is the entire difference between
      // this and allocating the node again.
      nodes.set(e.node, {
        ...node,
        ...(e.value === undefined ? {} : { value: e.value }),
        ...(e.values === undefined ? {} : { values: e.values }),
        ...(e.label === undefined ? {} : { label: e.label }),
        ...(e.role === undefined ? {} : { role: e.role }),
        ...(e.depth === undefined ? {} : { depth: e.depth }),
        ...(e.group === undefined ? {} : { group: e.group }),
        ...(e.order === undefined ? {} : { order: e.order }),
      });
      return { ...s, nodes };
    }
    case 'NodeDeleted': {
      if (!s.nodes.has(e.node)) return s;
      const nodes = new Map(s.nodes);
      nodes.delete(e.node);
      return { ...s, nodes };
    }
    case 'PointerSet': {
      const parent = s.nodes.get(e.from);
      if (parent === undefined) return s;
      const pointers = new Map(parent.pointers);
      if (e.to === null) {
        pointers.delete(e.slot);
      } else {
        pointers.set(e.slot, {
          to: e.to,
          kind: e.pointer ?? 'child',
          ...(e.weight === undefined ? {} : { weight: e.weight }),
          ...(e.directed === undefined ? {} : { directed: e.directed }),
        });
      }
      const nodes = new Map(s.nodes);
      nodes.set(e.from, { ...parent, pointers });
      return { ...s, nodes };
    }
    case 'NodeReused': {
      const reuseCount = new Map(s.reuseCount);
      reuseCount.set(e.node, (reuseCount.get(e.node) ?? 0) + 1);
      return { ...s, reuseCount };
    }
    case 'NodeVisited': {
      const visits = new Map(s.visits);
      visits.set(e.node, (visits.get(e.node) ?? 0) + 1);
      return { ...s, visits };
    }
    case 'RootsSet':
      return { ...s, roots: [...e.roots] };
    case 'VersionCommitted':
      return { ...s, versions: [...s.versions, [...e.roots]] };
    default: {
      const never: never = e;
      throw new Error(`unhandled event: ${JSON.stringify(never)}`);
    }
  }
}

/**
 * Snapshot every Nth step, so scrubbing replays at most this many events.
 *
 * Measured over real logs rather than guessed, and the surprise was which
 * resource is scarce. Scrub time is not: a 6 700-event red-black session
 * answers any step in under 5 ms at this interval, against a 50 ms budget, and
 * stays inside it even at 250. Memory is, because `reduce` copies the node map
 * on every event, so keyframes share no structure - that same session retained
 * 2.4 million scene cells at an interval of 8, and 600 thousand at 32 for a
 * mean scrub of barely a millisecond. Four times the headroom for four times
 * the replay is the trade worth taking; past here the curve turns and scrub
 * cost grows faster than the memory it saves.
 */
export const KEYFRAME_INTERVAL = 32;

/** Where one operation ends, so playback can step coarsely as well as finely. */
export interface Mark {
  readonly index: number;
  readonly label: string;
}

export class Timeline {
  readonly #log: SimEvent[] = [];
  readonly #keyframes = new Map<number, SceneState>([[0, EMPTY_SCENE]]);
  readonly #marks: Mark[] = [];
  #cursor: SceneState = EMPTY_SCENE;

  /** One call per operation. `label` is what the console typed. */
  append(events: readonly SimEvent[], label?: string): void {
    for (const e of events) {
      this.#log.push(e);
      this.#cursor = reduce(this.#cursor, e);
      if (this.#log.length % KEYFRAME_INTERVAL === 0) {
        this.#keyframes.set(this.#log.length, this.#cursor);
      }
    }
    if (label !== undefined && events.length > 0) {
      this.#marks.push({ index: this.#log.length, label });
    }
  }

  get length(): number {
    return this.#log.length;
  }

  get marks(): readonly Mark[] {
    return this.#marks;
  }

  eventAt(step: number): SimEvent | undefined {
    return this.#log[step];
  }

  /** State after `step` events. Clamped, so callers cannot walk off either end. */
  stateAt(step: number): SceneState {
    const n = Math.max(0, Math.min(Math.trunc(step), this.#log.length));
    let base = 0;
    for (const k of this.#keyframes.keys()) {
      if (k <= n && k > base) base = k;
    }
    let s = this.#keyframes.get(base) as SceneState;
    for (let i = base; i < n; i += 1) s = reduce(s, this.#log[i] as SimEvent);
    return s;
  }
}

/**
 * Canonical string form, for comparing two states for equality.
 *
 * **Every drawable field has to be in here.** This string is what the
 * re-derivation checks compare - `state(N)` walked forward against `state(N)`
 * scrubbed backward - so a field it leaves out is a field time travel is
 * allowed to get wrong. It used to carry only value, label, slot and origin,
 * which meant a B-tree node could lose all of its keys between the two routes,
 * a node could change role, depth or group, and an edge could reverse
 * direction, with every check in the repository still reporting a match.
 *
 * The rule when adding a field to `SceneNode` or `ScenePointer`: add it here
 * too, or state the reason it cannot be drawn.
 */
export function fingerprint(s: SceneState): string {
  const opt = (tag: string, v: number | string | undefined): string =>
    v === undefined ? '' : `${tag}${v}`;
  const nodes = [...s.nodes.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([id, n]) => {
      const pointers = [...n.pointers.entries()]
        .sort((a, b) => (a[0] < b[0] ? -1 : 1))
        .map(([slot, p]) => `${slot}${p.kind === 'link' ? '~' : ''}` +
          `${p.directed === true ? '!' : ''}>${p.to}${opt('@', p.weight)}`)
        .join(',');
      // `values` is spelled out rather than summarised: a B-tree node that
      // keeps its key count but reorders them is a different picture.
      const keys = n.values === undefined ? '' : `[${n.values.join('|')}]`;
      return `${id}=${n.value}${keys}${n.label}:${n.role}@${n.slot}#${n.origin}` +
        `${opt('d', n.depth)}${opt('g', n.group)}${opt('o', n.order)}` +
        `{${pointers}}x${s.reuseCount.get(id) ?? 0}v${s.visits.get(id) ?? 0}`;
    });
  const history = s.versions.map((v) => v.join('+')).join(',');
  return `r[${s.roots.join(',')}] h[${history}] ${nodes.join(' ')}`;
}
