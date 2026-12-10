/**
 * Checks the kit that checks everything else. Run directly:
 *
 *     node packages/plugin-sdk/src/sdk.check.ts
 *
 * Every plugin is judged by `runConformance`, every challenge by `judge`, and
 * every declared complexity by `runBenchmark` - and none of the three had
 * anything watching it. A conformance check that silently always passes would
 * take the whole repository's defence with it and nothing would say a word.
 *
 * So the subjects here are plugins built to be wrong, each in one specific way,
 * and the assertion is that the kit catches that way. A check that cannot fail
 * is the thing being tested for.
 */

import { createRng, type CommandSpec, type NodeId, type SimEvent } from '@algoverse/core';
import {
  ZERO_STATS, addStats, failed,
  type AlgorithmPlugin, type OperationResult, type PluginInstance, type StructureGraph,
} from './contract.ts';
import { runConformance } from './conformance.ts';
import { runBenchmark } from './benchmark.ts';
import { budgetOf, judge, targetOf, type Challenge } from './challenge.ts';

let failures = 0;
const check = (name: string, ok: boolean, detail = ''): void => {
  if (!ok) failures += 1;
  console.log(`  ${ok ? 'pass' : 'FAIL'}  ${name}${detail === '' ? '' : `  ${detail}`}`);
};

/* ── A plugin that is correct, and knobs to break it with ──────────── */

interface Flaws {
  /** Change the structure without saying so in the log. */
  readonly silentWrite?: boolean;
  /** Allocate a node nothing points at. */
  readonly strand?: boolean;
  /** Throw on a version that does not exist instead of returning an error. */
  readonly throwOnBadVersion?: boolean;
  /** Emit something that is not plain data. */
  readonly unserialisable?: boolean;
  /** Answer differently on a second identical run. */
  readonly nondeterministic?: boolean;
  /** Keep its nodes after reset(). */
  readonly stickyReset?: boolean;
  /** Give two commands the same name. */
  readonly duplicateCommand?: boolean;
  /** Report a key the log never mentioned. */
  readonly driftingValues?: boolean;
  /** Declare a challenge whose script does not run. */
  readonly brokenChallenge?: boolean;
}

const COMMANDS: readonly CommandSpec[] = [
  { name: 'build', summary: 'Make a chain of n nodes.', params: [{ name: 'values', kind: 'int-list' }] },
  { name: 'touch', summary: 'Walk the chain.', params: [{ name: 'version', kind: 'version' }] },
];

/**
 * A deliberately minimal structure: a chain of nodes, built in one command and
 * walked in another. It is correct as written, and each flaw below breaks
 * exactly one of the kit's promises.
 */
function stub(flaws: Flaws = {}): AlgorithmPlugin {
  let runs = 0;
  return {
    meta: { id: 'stub', name: 'Stub', category: 'test', summary: 'A chain, for testing the kit.' },
    commands: flaws.duplicateCommand === true
      ? [...COMMANDS, { name: 'build', summary: 'Again.', params: [] }]
      : COMMANDS,
    ...(flaws.brokenChallenge === true
      ? { challenges: [{ id: 'c', title: 'T', brief: 'B', target: ['build [1 2 3'] }] }
      : {}),
    createInstance: (): PluginInstance => {
      let nodes: { id: NodeId; value: number }[] = [];
      /** The stranded node, when this stub is the one that strands. */
      let extra: NodeId | null = null;
      return {
        execute(cmd): OperationResult {
          if (cmd.name === 'touch') {
            const v = cmd.args.get('version');
            const index = v !== undefined && v.kind === 'version' ? v.index : 0;
            if (index >= 1) {
              if (flaws.throwOnBadVersion === true) throw new Error(`no version ${index}`);
              return failed({ code: 'UNKNOWN_VERSION', message: `There is no version ${index}.` });
            }
            return {
              ok: true, value: nodes.length,
              events: nodes.map((n): SimEvent => ({ kind: 'NodeVisited', node: n.id })),
              statsDelta: { queries: 1, nodeVisits: nodes.length },
            };
          }

          const arg = cmd.args.get('values');
          const values = arg !== undefined && arg.kind === 'int-list' ? arg.values : [];
          runs += 1;
          const drift = flaws.nondeterministic === true ? runs : 0;
          const events: SimEvent[] = [];
          nodes = values.map((value, i) => ({ id: i as NodeId, value: value + drift }));
          for (const n of nodes) {
            events.push({
              kind: 'NodeAllocated', node: n.id, value: n.value,
              ...(flaws.driftingValues === true ? { values: [n.value] } : {}),
              label: `${n.value}`, role: 'cell', depth: 0,
              slot: `s${n.id}`, origin: 0,
            });
          }
          for (let i = 1; i < nodes.length; i += 1) {
            events.push({
              kind: 'PointerSet',
              from: (nodes[i - 1] as { id: NodeId }).id, slot: 'next',
              to: (nodes[i] as { id: NodeId }).id,
            });
          }
          if (flaws.strand === true) {
            extra = nodes.length as NodeId;
            events.push({
              kind: 'NodeAllocated', node: extra, value: -1, label: 'orphan',
              role: 'cell', depth: 0, slot: 's-orphan', origin: 0,
            });
          }
          if (flaws.silentWrite === true) nodes.push({ id: 99 as NodeId, value: 99 });
          if (flaws.unserialisable === true) {
            // A function cannot survive JSON, which is the whole of rule two.
            events.push({ kind: 'NodeVisited', node: 0 as NodeId, extra: () => 1 } as unknown as SimEvent);
          }
          events.push({ kind: 'RootsSet', roots: nodes.length === 0 ? [] : [0 as NodeId] });
          return { ok: true, value: nodes.length, events, statsDelta: { updates: 1 } };
        },
        getStructure(): StructureGraph {
          // The stranded node is reported exactly as the log described it, so
          // the only thing wrong with this plugin is that nothing points at it.
          const orphan = extra === null
            ? []
            : [{ id: extra, label: 'orphan', value: -1, role: 'cell', depth: 0,
                 slot: 's-orphan', origin: 0 }];
          return {
            layout: 'linear',
            nodes: [...nodes.map((n) => ({
              id: n.id, label: `${n.value}`, value: n.value,
              // Reporting keys the log never carried: the drift the kit has to
              // see, because `values` is what a B-tree node is drawn from.
              ...(flaws.driftingValues === true ? { values: [n.value + 1] } : {}),
              role: 'cell', depth: 0, slot: `s${n.id}`,
              origin: 0,
            })), ...orphan],
            edges: nodes.slice(1).map((n, i) => ({
              from: (nodes[i] as { id: NodeId }).id, to: n.id, slot: 'next', reused: false,
            })),
            roots: nodes.length === 0 ? [] : [0 as NodeId],
          };
        },
        serialize: () => ({ schemaVersion: 1, pluginId: 'stub', data: nodes.map((n) => n.value) }),
        reset(): void {
          if (flaws.stickyReset === true) return;
          nodes = [];
          extra = null;
        },
      };
    },
  };
}

const SCRIPT = ['build [1 2 3 4]', 'touch v0'];
const verdictOf = (plugin: AlgorithmPlugin, name: string): boolean | undefined =>
  runConformance(plugin, SCRIPT).find((r) => r.name === name)?.ok;

/* ── The kit passes something correct ──────────────────────────────── */

console.log('\nthe kit on a plugin that is right');

const clean = runConformance(stub(), SCRIPT);
check('a correct plugin passes every check', clean.every((r) => r.ok),
  clean.filter((r) => !r.ok).map((r) => `${r.name}: ${r.detail}`).join('; ')
    || `${clean.length} checks`);
check('and the kit actually ran something', clean.length >= 15, `${clean.length} checks`);
check('a check that could not be exercised is marked skipped, not passed', (() => {
  // The probe for bad versions needs a versioned command; without one it must
  // say so rather than report a pass nobody earned.
  const unversioned: AlgorithmPlugin = {
    ...stub(),
    commands: [COMMANDS[0] as CommandSpec],
  };
  const r = runConformance(unversioned, ['build [1 2]'])
    .find((x) => x.name === 'missing versions produce an error, not a throw');
  return r?.skipped === true;
})());

/* ── And fails each specific thing it promises to catch ────────────── */

console.log('');
console.log('the kit on plugins that are wrong, one way each');

const broken: readonly (readonly [string, Flaws, string])[] = [
  ['a write the log never mentioned', { silentWrite: true }, 'event log describes the structure'],
  ['keys that drift from the log', { driftingValues: true }, 'event log describes the structure'],
  ['a node nothing points at', { strand: true }, 'every allocated node is reachable'],
  ['a throw where an error belongs', { throwOnBadVersion: true },
    'missing versions produce an error, not a throw'],
  ['an event that is not plain data', { unserialisable: true },
    'events survive a JSON round trip'],
  ['an answer that changes between runs', { nondeterministic: true },
    'same script emits an identical log'],
  ['a reset that resets nothing', { stickyReset: true }, 'reset clears the structure'],
  ['two commands with one name', { duplicateCommand: true }, 'command names are unique'],
  ['a challenge whose target does not build', { brokenChallenge: true },
    'challenges build their targets'],
];

for (const [name, flaws, expect] of broken) {
  check(`catches ${name}`, verdictOf(stub(flaws), expect) === false, expect);
}

check('and catches nothing else while doing it', (() => {
  // A flaw must fail its own check and no other, or the kit's reports are not
  // worth reading.
  for (const [, flaws, expect] of broken) {
    const results = runConformance(stub(flaws), SCRIPT);
    const unexpected = results.filter((r) => !r.ok && r.name !== expect);
    // A silent write also strands the node it wrote, which is honest.
    const allowed = flaws.silentWrite === true ? ['every allocated node is reachable'] : [];
    const surprises = unexpected.filter((r) => !allowed.includes(r.name));
    if (surprises.length > 0) {
      console.log(`      (${JSON.stringify(flaws)} also failed: ` +
        `${surprises.map((r) => `${r.name} - ${r.detail}`).join('; ')})`);
      return false;
    }
  }
  return true;
})(), 'each flaw fails its own check and no other');

/* ── Challenges ────────────────────────────────────────────────────── */

console.log('');
console.log('judging a challenge');

const plugin = stub();
const target: Challenge = { id: 'chain', title: 'Chain', brief: 'Build it.', target: ['build [1 2 3]'] };

check('a target builds', targetOf(plugin, target).ok);
check('a budget defaults to the length of the target', budgetOf(target) === 1);
check('an explicit budget wins', budgetOf({ ...target, budget: 5 }) === 5);

const built = targetOf(plugin, target);
check('the target shape is reached by the same script', (() => {
  if (!built.ok) return false;
  const mine = targetOf(plugin, target);
  return mine.ok && judge(built.structure, mine.structure, 1, 1).state === 'solved';
})());

check('a different shape is not solved', (() => {
  if (!built.ok) return false;
  const other = targetOf(plugin, { ...target, target: ['build [1 2]'] });
  return other.ok && judge(built.structure, other.structure, 1, 1).state !== 'solved';
})());

check('matching after the budget is spent does not count', (() => {
  if (!built.ok) return false;
  return judge(built.structure, built.structure, 2, 1).state === 'out-of-moves';
})(), 'the one thing a budget exists to stop');

check('an unfinished attempt is still playing', (() => {
  if (!built.ok) return false;
  const empty = plugin.createInstance({ rng: createRng(1) }).getStructure();
  const v = judge(built.structure, empty, 0, 3);
  return v.state === 'playing' && v.left === 3;
})());

/* ── Benchmarks ────────────────────────────────────────────────────── */

console.log('');
console.log('measuring');

const measurable: AlgorithmPlugin = {
  ...stub(),
  benchmark: {
    sizes: [4, 8, 16],
    setup: (n) => [`build [${Array.from({ length: n }, (_, i) => i + 1).join(' ')}]`],
    probes: () => ['touch v0'],
    command: 'touch',
  },
};

check('a plugin with no benchmark measures nothing', runBenchmark(stub()) === null);
check('a benchmark runs every size', runBenchmark(measurable)?.measurements.length === 3);
check('and skips none of them', runBenchmark(measurable)?.skipped === 0);
check('cost tracks the size it was told to expect', (() => {
  const r = runBenchmark(measurable);
  const visits = r?.measurements.map((m) => m.visits) ?? [];
  return String(visits) === String([4, 8, 16]);
})(), 'a walk of n nodes visits n nodes');

check('a probe that cannot run is counted, not hidden', (() => {
  /*
   * The field exists precisely to surface a benchmark describing itself
   * wrongly. Nothing read it until now, so a plugin whose probes stopped
   * parsing just quietly produced fewer points.
   */
  const wrong: AlgorithmPlugin = {
    ...measurable,
    benchmark: { ...measurable.benchmark as NonNullable<AlgorithmPlugin['benchmark']>,
      probes: () => ['touch v9'] },
  };
  const r = runBenchmark(wrong);
  return r !== null && r.skipped === 3 && r.measurements.length === 0;
})());

check('a setup that cannot run is counted too', (() => {
  const wrong: AlgorithmPlugin = {
    ...measurable,
    benchmark: { ...measurable.benchmark as NonNullable<AlgorithmPlugin['benchmark']>,
      setup: () => ['build nonsense'] },
  };
  return runBenchmark(wrong)?.skipped === 3;
})());

check('the declared complexity is read off the command spec', (() => {
  const declared: AlgorithmPlugin = {
    ...measurable,
    commands: COMMANDS.map((c) => (c.name === 'touch' ? { ...c, complexity: 'O(n)' } : c)),
  };
  return runBenchmark(declared)?.declared === 'O(n)' && runBenchmark(measurable)?.declared === null;
})());

/* ── Statistics arithmetic ─────────────────────────────────────────── */

console.log('');
console.log('statistics');

check('everything starts at zero', Object.values(ZERO_STATS).every((v) => v === 0));
check('counters add', addStats(ZERO_STATS, { queries: 2 }).queries === 2);
check('and keep adding', addStats(addStats(ZERO_STATS, { queries: 2 }), { queries: 3 }).queries === 5);
check('height replaces rather than accumulating', (() => {
  // It is a level, not a tally: two updates do not make a tree twice as tall.
  const once = addStats(ZERO_STATS, { height: 4 });
  return addStats(once, { height: 3 }).height === 3;
})());
check('an absent height is left alone', addStats(addStats(ZERO_STATS, { height: 4 }), {}).height === 4);
check('an absent counter adds nothing', addStats(addStats(ZERO_STATS, { queries: 2 }), {}).queries === 2);

console.log(`\n${failures === 0 ? 'all checks passed' : `${failures} FAILED`}\n`);
process.exitCode = failures === 0 ? 0 : 1;
