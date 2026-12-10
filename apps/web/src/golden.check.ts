/**
 * Golden event logs. Run directly:
 *
 *     node apps/web/src/golden.check.ts
 *     UPDATE_GOLDEN=1 node apps/web/src/golden.check.ts     # after an intended change
 *
 * The third layer of the testing strategy, and the one the others cannot do.
 * A property test says a structure answers correctly; a re-derivation test says
 * scrubbing it is faithful. Neither notices when a plugin quietly starts
 * drawing a different picture - a node that stops being highlighted, an edge
 * that loses its weight, a label that changes - because every one of those is
 * still correct by every property anyone wrote down.
 *
 * So the log itself is the fixture. A diff in `apps/web/fixtures/*.log.json`
 * is a change to what a reader will see, and it has to be looked at and
 * accepted rather than discovered later in a screenshot.
 *
 * This lives beside the engine because the engine is where the plugin registry
 * is. Core cannot hold it - every plugin depends on core, so core depending on
 * every plugin would close the loop.
 */

import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Timeline, createRng, digestOf, parseCommand, type SimEvent } from '@algoverse/core';
import type { AlgorithmPlugin } from '@algoverse/plugin-sdk';
import { PLUGINS } from './engine.ts';

const here = dirname(fileURLToPath(import.meta.url));
const FIXTURES = resolve(here, '../fixtures');
const UPDATE = process.env['UPDATE_GOLDEN'] === '1';

let failures = 0;
const check = (name: string, ok: boolean, detail = ''): void => {
  if (!ok) failures += 1;
  console.log(`  ${ok ? 'pass' : 'FAIL'}  ${name}${detail === '' ? '' : `  ${detail}`}`);
};

const pluginOf = (id: string): AlgorithmPlugin => {
  const found = PLUGINS.find((p) => p.meta.id === id);
  if (found === undefined) throw new Error(`no plugin "${id}"`);
  return found;
};

/** Run a script and return everything the picture is built from. */
function logOf(plugin: AlgorithmPlugin, script: readonly string[]): {
  readonly events: readonly SimEvent[];
  readonly marks: readonly { index: number; label: string }[];
  readonly rejected: readonly string[];
} {
  const inst = plugin.createInstance({ rng: createRng(1) });
  const timeline = new Timeline();
  const events: SimEvent[] = [];
  const rejected: string[] = [];
  for (const line of script) {
    const parsed = parseCommand(line, plugin.commands);
    if (!parsed.ok) { rejected.push(`${line} -> ${parsed.error.code}`); continue; }
    const r = inst.execute(parsed.command);
    if (!r.ok) rejected.push(`${line} -> ${r.error.code}`);
    timeline.append(r.events, line);
    events.push(...r.events);
  }
  return { events, marks: [...timeline.marks], rejected };
}

/*
 * The full-log fixtures. Not all thirty-one: a readable diff is the entire
 * point, and six structures chosen to cover the ways a picture can be built
 * carry that better than thirty-one nobody opens.
 */
const WATCHED: readonly (readonly [string, readonly string[], string])[] = [
  ['persistent-segment-tree', ['build [3 1 4 1 5]', 'update v0 2 9', 'query v1 1 3', 'compare v0 v1'],
    'path copying, versions, and memory shared between them'],
  ['stack', ['push 1', 'push 2', 'pop', 'peek'],
    'the simplest structure there is, so a change here is never subtle'],
  ['graph', ['build [1 2 2 3 1 3]', 'bfs 1', 'components'],
    'the force layout, and a traversal that only highlights'],
  ['persistent-btree', ['build [1 2 3 4 5]', 'insert v0 6', 'find v1 4'],
    'a node holding several keys at once'],
  ['suffix-tree', ['build abcabc', 'repeated'],
    'edges whose labels change as the structure is built'],
  ['heap', ['build [5 3 8 1]', 'push 0', 'pop'],
    'nodes that are positions rather than values'],
];

console.log('\ngolden event logs');

for (const [id, script, why] of WATCHED) {
  const plugin = pluginOf(id);
  const run = logOf(plugin, script);
  const path = resolve(FIXTURES, `${id}.log.json`);
  const current = JSON.stringify(
    { plugin: id, why, script, marks: run.marks, events: run.events },
    null, 2,
  ) + '\n';

  if (run.rejected.length > 0) {
    check(`${id}: every command in the fixture script runs`, false, run.rejected.join('; '));
    continue;
  }

  if (UPDATE || !existsSync(path)) {
    mkdirSync(FIXTURES, { recursive: true });
    writeFileSync(path, current, 'utf8');
    check(`${id}: fixture written`, true, `${run.events.length} events - review the diff`);
    continue;
  }

  const saved = readFileSync(path, 'utf8');
  if (saved === current) {
    check(`${id}: the log is unchanged`, true, `${run.events.length} events, ${why}`);
    continue;
  }

  // Name the first difference rather than printing two whole logs.
  const a = saved.split('\n');
  const b = current.split('\n');
  let at = 0;
  while (at < a.length && at < b.length && a[at] === b[at]) at += 1;
  check(`${id}: the log is unchanged`, false,
    `line ${at + 1}: was ${JSON.stringify(a[at] ?? '<end>')}, now ${JSON.stringify(b[at] ?? '<end>')}`);
}

/*
 * And a digest for every structure, so nothing is left unguarded. A digest
 * cannot say what changed - that is what the fixtures above are for - but it
 * can say that something did, for the twenty-five not watched in full.
 */
console.log('');
console.log('log digests, for every registered structure');

const DIGESTS = resolve(FIXTURES, 'digests.json');

/**
 * A script for a plugin, taken from its own benchmark so no second list of
 * commands has to be kept in step with thirty-one plugins. A benchmark already
 * says how to build this structure and what is worth doing to it.
 */
function scriptFor(plugin: AlgorithmPlugin): readonly string[] | null {
  const b = plugin.benchmark;
  if (b === undefined) return null;
  const n = b.sizes[0] ?? 8;
  return [...b.setup(n), ...b.probes(n)];
}

const digests: Record<string, string> = {};
const noBenchmark: string[] = [];
for (const plugin of [...PLUGINS].sort((a, b) => (a.meta.id < b.meta.id ? -1 : 1))) {
  const script = scriptFor(plugin);
  if (script === null) { noBenchmark.push(plugin.meta.id); continue; }
  const run = logOf(plugin, script);
  digests[plugin.meta.id] = `${digestOf(run.events)}:${run.events.length}`;
}

check('every structure has a benchmark to build a script from', noBenchmark.length === 0,
  noBenchmark.length === 0 ? `${Object.keys(digests).length} structures` : noBenchmark.join(', '));

const text = JSON.stringify(digests, null, 2) + '\n';
if (UPDATE || !existsSync(DIGESTS)) {
  mkdirSync(FIXTURES, { recursive: true });
  writeFileSync(DIGESTS, text, 'utf8');
  check('digests written', true, `${Object.keys(digests).length} structures`);
} else {
  const saved = JSON.parse(readFileSync(DIGESTS, 'utf8')) as Record<string, string>;
  const moved = Object.keys(digests).filter((id) => saved[id] !== digests[id]);
  const gone = Object.keys(saved).filter((id) => digests[id] === undefined);
  const added = Object.keys(digests).filter((id) => saved[id] === undefined);
  check('no structure draws a different log than it used to', moved.length === 0,
    moved.length === 0
      ? `${Object.keys(digests).length} structures unchanged`
      : moved.map((id) => `${id}: ${saved[id]} -> ${digests[id]}`).join(', '));
  check('no structure has quietly disappeared', gone.length === 0, gone.join(', ') || 'none');
  if (added.length > 0) {
    check('new structures have been recorded', false,
      `${added.join(', ')} - run with UPDATE_GOLDEN=1`);
  }
}

if (failures > 0) {
  console.log('');
  console.log('A golden log changed. That is not automatically wrong - it is a change to');
  console.log('what someone will see. Read the diff, and if it is intended:');
  console.log('');
  console.log('    UPDATE_GOLDEN=1 node apps/web/src/golden.check.ts');
}

console.log(`\n${failures === 0 ? 'all checks passed' : `${failures} FAILED`}\n`);
process.exitCode = failures === 0 ? 0 : 1;
