/**
 * The conformance kit. Every plugin runs it.
 *
 * These checks are generic - the kit is handed a plugin and a script of
 * command strings, and derives everything else. It never names a command.
 */

import {
  Timeline, createRng, parseCommand, reachableFrom, sceneToStructure, shapeOf,
  type CommandSpec, type NodeId, type SimEvent,
} from '@algoverse/core';
import type { AlgorithmPlugin, PluginInstance, StructureGraph } from './contract.ts';
import { budgetOf, targetOf } from './challenge.ts';

export interface ConformanceResult {
  readonly name: string;
  readonly ok: boolean;
  readonly detail: string;
  /** True when the plugin has nothing for this check to examine. Not a pass. */
  readonly skipped?: boolean;
}

interface RunOutcome {
  readonly events: readonly SimEvent[];
  readonly failedLine: string | null;
  readonly threw: string | null;
}

function runScript(
  inst: PluginInstance,
  commands: readonly CommandSpec[],
  script: readonly string[],
): RunOutcome {
  const events: SimEvent[] = [];
  for (const line of script) {
    const parsed = parseCommand(line, commands);
    if (!parsed.ok) return { events, failedLine: `${line} -> ${parsed.error.code}`, threw: null };
    try {
      const r = inst.execute(parsed.command);
      events.push(...r.events);
      if (!r.ok) return { events, failedLine: `${line} -> ${r.error.code}`, threw: null };
    } catch (e) {
      return { events, failedLine: line, threw: e instanceof Error ? e.message : String(e) };
    }
  }
  return { events, failedLine: null, threw: null };
}

/**
 * The event log must fully describe the structure. If a plugin mutates state
 * without emitting an event, replay diverges from reality and time travel is
 * silently broken - this is what catches it.
 */
function logDescribesStructure(events: readonly SimEvent[], structure: StructureGraph): string | null {
  const tl = new Timeline();
  tl.append(events);
  const derived = sceneToStructure(tl.stateAt(tl.length), structure.layout);

  if (derived.nodes.length !== structure.nodes.length) {
    return `log yields ${derived.nodes.length} nodes, structure reports ${structure.nodes.length}`;
  }

  const byId = new Map(derived.nodes.map((n) => [n.id, n]));
  for (const n of structure.nodes) {
    const d = byId.get(n.id);
    if (d === undefined) return `node ${String(n.id)} missing from replayed log`;
    // Every drawable field, not just the obvious two: a slot or origin that
    // disagrees puts the node in the wrong place or the wrong colour, and a
    // `group` or `order` that disagrees puts it in the wrong partition or the
    // wrong column.
    for (const field of ['label', 'value', 'role', 'depth', 'slot', 'origin', 'group', 'order'] as const) {
      if (d[field] !== n[field]) {
        return `node ${String(n.id)} ${field}: log says ${String(d[field])}, structure says ${String(n[field])}`;
      }
    }
    // `values` is an array, so it needs comparing elementwise rather than by
    // identity. A B-tree node is the reason this field exists, and without
    // this line its keys could drift from the log entirely unnoticed.
    const keysOf = (v: readonly number[] | undefined): string => (v === undefined ? '-' : v.join(','));
    if (keysOf(d.values) !== keysOf(n.values)) {
      return `node ${String(n.id)} values: log says [${keysOf(d.values)}], structure says [${keysOf(n.values)}]`;
    }
  }

  /*
   * An edge's identity has to include everything drawn from it. Direction,
   * weight and whether the pointer is part of the hierarchy all change the
   * picture, so a log that disagrees with the plugin about any of them is a
   * log that cannot reproduce what the plugin reports.
   */
  const key = (e: {
    from: NodeId; to: NodeId; slot: string; reused: boolean;
    kind?: 'child' | 'link'; weight?: number; directed?: boolean;
  }): string =>
    `${e.from}-${e.slot}->${e.to}${e.reused ? '*' : ''}` +
    `${(e.kind ?? 'child') === 'link' ? '~' : ''}${e.directed === true ? '!' : ''}` +
    `${e.weight === undefined ? '' : `@${e.weight}`}`;
  const fromLog = new Set(derived.edges.map(key));
  const fromPlugin = new Set(structure.edges.map(key));
  if (fromLog.size !== fromPlugin.size) {
    return `log yields ${fromLog.size} edges, structure reports ${fromPlugin.size}`;
  }
  for (const k of fromPlugin) {
    if (!fromLog.has(k)) return `edge ${k} is in the structure but not the log`;
  }

  if (String(derived.roots) !== String(structure.roots)) {
    return `roots differ: log [${derived.roots.join(',')}] vs structure [${structure.roots.join(',')}]`;
  }
  return null;
}

/**
 * Whether anything in here would not survive being written down.
 *
 * Comparing `stringify(parse(stringify(x)))` against `stringify(x)` looks like
 * a round-trip test and is not one: `JSON.stringify` *drops* functions,
 * symbols and `undefined` properties rather than failing on them, so both
 * sides come back equal and the event sails through. It has to be the original
 * object that is examined, not its shadow.
 *
 * Rule two of the architecture is that an event is pure serialisable data -
 * no functions, closures, class instances, DOM references or object identity.
 * This is the only thing that enforces it, and saving, sharing and replay all
 * rest on it.
 */
function notPlainData(value: unknown, path = 'events'): string | null {
  if (value === null) return null;
  switch (typeof value) {
    case 'string':
    case 'boolean':
      return null;
    case 'number':
      // NaN and the infinities all come back as null, so a log containing one
      // does not replay to what it was.
      return Number.isFinite(value) ? null : `${path} is ${String(value)}, which JSON cannot carry`;
    case 'bigint':
    case 'function':
    case 'symbol':
    case 'undefined':
      return `${path} is a ${typeof value}, which JSON drops silently`;
    default:
  }
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i += 1) {
      const bad = notPlainData(value[i], `${path}[${i}]`);
      if (bad !== null) return bad;
    }
    return null;
  }
  const proto = Object.getPrototypeOf(value as object);
  if (proto !== Object.prototype && proto !== null) {
    // A Map, a Date, a class instance: each serialises to something that is
    // not itself, so replay would rebuild a different thing.
    return `${path} is a ${(value as object).constructor?.name ?? 'class instance'}, not a plain object`;
  }
  for (const [key, inner] of Object.entries(value as Record<string, unknown>)) {
    const bad = notPlainData(inner, `${path}.${key}`);
    if (bad !== null) return bad;
  }
  return null;
}

function synthesize(spec: CommandSpec, versionText: string): string {
  return [
    spec.name,
    // Every param kind needs a stand-in, or a plugin using a newer kind
    // reports "could not parse probe" instead of actually being probed.
    ...spec.params.map((p) => ({
      version: versionText,
      int: '0',
      'int-list': '[1 2 3]',
      word: 'probe',
      'word-list': '[probe]',
    }[p.kind])),
  ].join(' ');
}

export function runConformance(
  plugin: AlgorithmPlugin,
  script: readonly string[],
): readonly ConformanceResult[] {
  const out: ConformanceResult[] = [];
  const add = (name: string, ok: boolean, detail = ''): void => {
    out.push({ name, ok, detail });
  };
  const skip = (name: string, detail: string): void => {
    out.push({ name, ok: true, detail, skipped: true });
  };
  const fresh = (): PluginInstance => plugin.createInstance({ rng: createRng(1) });

  // 1. Metadata
  const m = plugin.meta;
  add('meta is complete',
    m.id.length > 0 && m.name.length > 0 && m.category.length > 0 && m.summary.length > 0, m.id);

  // 2. Command specs are well formed
  const names = plugin.commands.map((c) => c.name);
  add('command names are unique', new Set(names).size === names.length, `${names.length} commands`);
  add('command names are lowercase', names.every((n) => n === n.toLowerCase() && n.length > 0));
  add('declares at least one command', plugin.commands.length > 0);
  add('param names are unique per command',
    plugin.commands.every((c) => new Set(c.params.map((p) => p.name)).size === c.params.length));

  // 3. The script runs
  const inst = fresh();
  const run = runScript(inst, plugin.commands, script);
  add('script executes without error', run.failedLine === null && run.threw === null,
    run.threw !== null ? `threw: ${run.threw}` : (run.failedLine ?? `${script.length} commands`));
  add('operations emit events', run.events.length > 0, `${run.events.length} events`);

  // 4. Events are plain data
  const impure = notPlainData(run.events);
  add('events survive a JSON round trip', impure === null, impure ?? `${run.events.length} events`);

  // 5. The log fully describes the structure
  const mismatch = logDescribesStructure(run.events, inst.getStructure());
  add('event log describes the structure', mismatch === null, mismatch ?? 'log replay matches');

  // 6. Determinism
  const again = runScript(fresh(), plugin.commands, script);
  add('same script emits an identical log',
    JSON.stringify(again.events) === JSON.stringify(run.events));

  // 7. Serialisation
  const state = inst.serialize();
  add('serialised state is versioned and attributed',
    Number.isInteger(state.schemaVersion) && state.schemaVersion > 0 && state.pluginId === m.id,
    `schemaVersion ${state.schemaVersion}`);
  add('serialised state survives a JSON round trip',
    JSON.stringify(JSON.parse(JSON.stringify(state))) === JSON.stringify(state));

  // 8. Reset
  const resettable = fresh();
  runScript(resettable, plugin.commands, script);
  resettable.reset();
  const after = resettable.getStructure();
  add('reset clears the structure', after.nodes.length === 0 && after.roots.length === 0,
    `${after.nodes.length} nodes remain`);

  // 8b. Nothing allocated should be stranded
  const finalGraph = inst.getStructure();
  const live = reachableFrom(finalGraph, finalGraph.roots);
  const stranded = finalGraph.nodes.filter((n) => !live.has(n.id)).length;
  add('every allocated node is reachable', stranded === 0,
    stranded === 0
      ? `${finalGraph.nodes.length} nodes, all live`
      : `${stranded} of ${finalGraph.nodes.length} unreachable - allocated then discarded`);

  // 9. Every challenge can be met
  const challenges = plugin.challenges ?? [];
  if (challenges.length === 0) {
    skip('challenges build their targets', 'no challenges declared');
  } else {
    const ids = challenges.map((c) => c.id);
    const empty = shapeOf(fresh().getStructure());
    let problem: string | null = new Set(ids).size === ids.length ? null : 'challenge ids repeat';
    for (const c of challenges) {
      if (problem !== null) break;
      const built = targetOf(plugin, c);
      if (!built.ok) problem = `${c.id}: "${built.line}" -> ${built.error.code}`;
      else if (shapeOf(built.structure) === empty) problem = `${c.id}: the target is an empty structure`;
      else if (!Number.isInteger(budgetOf(c)) || budgetOf(c) < 1) problem = `${c.id}: budget must be a positive integer`;
      else if (c.title.length === 0 || c.brief.length === 0) problem = `${c.id}: needs a title and a brief`;
    }
    // The target script is itself a solution, so a budget below its length is
    // only fair if a shorter route exists - which this kit cannot prove, so it
    // is left to the plugin's own checks.
    add('challenges build their targets', problem === null, problem ?? `${challenges.length} challenges`);
  }

  // 10. Bad semantics are returned, never thrown
  const versioned = plugin.commands.filter((c) => c.params.some((p) => p.kind === 'version'));
  if (versioned.length === 0) {
    // Reporting this as a pass would be a lie: nothing was exercised.
    skip('missing versions produce an error, not a throw', 'no versioned commands to probe');
    return out;
  }
  let returnedCleanly = true;
  let note = `${versioned.length} commands probed`;
  for (const spec of versioned) {
    const probe = parseCommand(synthesize(spec, 'v999'), plugin.commands);
    if (!probe.ok) { returnedCleanly = false; note = `could not parse probe for ${spec.name}`; break; }
    try {
      const r = fresh().execute(probe.command);
      if (r.ok) { returnedCleanly = false; note = `${spec.name} accepted version 999`; break; }
    } catch (e) {
      returnedCleanly = false;
      note = `${spec.name} threw: ${e instanceof Error ? e.message : String(e)}`;
      break;
    }
  }
  add('missing versions produce an error, not a throw', returnedCleanly, note);

  return out;
}
