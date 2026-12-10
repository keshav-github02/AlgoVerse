/**
 * Conformance and property tests for the persistent trie.
 *
 *     node packages/plugins/persistent-trie/src/plugin.check.ts
 */

import { createRng, help, layout, parseCommand, type OperationError } from '@algoverse/core';
import { runConformance, type PluginInstance } from '@algoverse/plugin-sdk';
import { persistentTrie as plugin } from './plugin.ts';

let failures = 0;
const check = (name: string, ok: boolean, detail = ''): void => {
  if (!ok) failures += 1;
  console.log(`  ${ok ? 'pass' : 'FAIL'}  ${name}${detail ? `  ${detail}` : ''}`);
};

const fresh = (): PluginInstance => plugin.createInstance({ rng: createRng(1) });

function run(inst: PluginInstance, line: string): { value: unknown; error: OperationError | null } {
  const parsed = parseCommand(line, plugin.commands);
  if (!parsed.ok) return { value: null, error: parsed.error };
  const r = inst.execute(parsed.command);
  return r.ok ? { value: r.value, error: null } : { value: null, error: r.error };
}

const has = (inst: PluginInstance, v: number, word: string): boolean =>
  (run(inst, `contains v${v} ${word}`).value as { found: boolean }).found;
const countOf = (inst: PluginInstance, v: number, prefix: string): number =>
  (run(inst, `count v${v} ${prefix}`).value as { words: number }).words;

/* ── 1. Conformance ────────────────────────────────────────────────── */

console.log('\nconformance');
for (const r of runConformance(plugin, ['build [cat car card dog]', 'insert v0 care', 'contains v1 care'])) {
  const tag = r.skipped === true ? 'skip' : r.ok ? 'pass' : 'FAIL';
  if (!r.ok) failures += 1;
  console.log(`  ${tag}  ${r.name}${r.detail ? `  ${r.detail}` : ''}`);
}

/* ── 2. Correctness ────────────────────────────────────────────────── */

console.log('\ncorrectness');

const inst = fresh();
run(inst, 'build [cat car card dog]');

check('every word is present', ['cat', 'car', 'card', 'dog'].every((w) => has(inst, 0, w)));
check('a prefix is not a word', !has(inst, 0, 'ca'), 'ca is a prefix of car, not stored');
check('an absent word is absent', !has(inst, 0, 'cot'));
check('prefix counts are right',
  countOf(inst, 0, 'ca') === 3 && countOf(inst, 0, 'car') === 2 && countOf(inst, 0, 'd') === 1,
  `ca=${countOf(inst, 0, 'ca')}, car=${countOf(inst, 0, 'car')}, d=${countOf(inst, 0, 'd')}`);
check('the empty-ish prefix counts everything', countOf(inst, 0, 'c') === 3);
check('an unknown prefix counts nothing', countOf(inst, 0, 'zzz') === 0);

run(inst, 'insert v0 care');
check('insert adds the word', has(inst, 1, 'care'));
check('the earlier version does not have it', !has(inst, 0, 'care'));
check('counts update in the new version only',
  countOf(inst, 1, 'car') === 3 && countOf(inst, 0, 'car') === 2);
check('a duplicate insert is refused',
  run(inst, 'insert v0 cat').error?.code === 'PRECONDITION_FAILED');
check('inserting a prefix of an existing word works', (() => {
  const p = fresh();
  run(p, 'build [card]');
  run(p, 'insert v0 car');
  return has(p, 1, 'car') && has(p, 1, 'card') && !has(p, 0, 'car');
})());
check('an unknown version is refused with the list',
  (run(inst, 'contains v9 cat').error?.hint ?? '').includes('v0'));

/* ── 3. Sharing ────────────────────────────────────────────────────── */

console.log('\nsharing');

check('prefixes are shared between words', (() => {
  const p = fresh();
  // cat, car, card share "ca"; a trie storing each separately would need more.
  const r = run(p, 'build [cat car card]').value as { nodes: number };
  return r.nodes < 'cat'.length + 'car'.length + 'card'.length + 1;
})(), (() => {
  const p = fresh();
  const r = run(p, 'build [cat car card]').value as { nodes: number };
  return `${r.nodes} nodes for 10 letters`;
})());

check('an insert allocates one node per letter plus the root', (() => {
  const p = fresh();
  run(p, 'build [cat]');
  const r = run(p, 'insert v0 dog').value as { allocated: number };
  return r.allocated === 4;
})(), 'd, o, g and a new root');

check('compare reports real reuse', (() => {
  const p = fresh();
  run(p, 'build [cat car card dog]');
  run(p, 'insert v0 care');
  const r = run(p, 'compare v0 v1').value as { sharedPercent: number };
  return r.sharedPercent > 30 && r.sharedPercent < 100;
})(), (() => {
  const p = fresh();
  run(p, 'build [cat car card dog]');
  run(p, 'insert v0 care');
  return `${(run(p, 'compare v0 v1').value as { sharedPercent: number }).sharedPercent}% of v1 reused`;
})());

/* ── 4. Many children, which nothing before this had ───────────────── */

console.log('\nfan-out');

const wide = fresh();
run(wide, `build [${'abcdefghijklmnopqrstuvwxyz'.split('').map((c) => `${c}x`).join(' ')}]`);

check('the root has twenty-six children', (() => {
  const g = wide.getStructure();
  const root = g.roots[0];
  return g.edges.filter((e) => e.from === root).length === 26;
})());

check('children are laid out in alphabetical order', (() => {
  const scene = layout(wide.getStructure());
  const firstLetters = scene.nodes
    .filter((n) => n.node.slot.length === 3 && n.node.slot.startsWith('p:'))
    .sort((a, b) => a.x - b.x)
    .map((n) => n.node.slot.slice(2));
  return firstLetters.join('') === 'abcdefghijklmnopqrstuvwxyz';
})(), 'a to z, left to right');

check('no two nodes overlap on a row', (() => {
  const scene = layout(wide.getStructure());
  const rows = new Map<number, { x: number; width: number }[]>();
  for (const n of scene.nodes) rows.set(n.y, [...(rows.get(n.y) ?? []), { x: n.x, width: n.width }]);
  for (const row of rows.values()) {
    const sorted = [...row].sort((a, b) => a.x - b.x);
    for (let i = 1; i < sorted.length; i += 1) {
      const a = sorted[i - 1] as { x: number; width: number };
      const b = sorted[i] as { x: number; width: number };
      if (b.x - a.x < (a.width + b.width) / 2) return false;
    }
  }
  return true;
})(), `${Math.round(layout(wide.getStructure()).width)}px wide`);

/* ── 5. Property test against a plain set ──────────────────────────── */

console.log('\nproperty test vs a plain set');

const rng = createRng(20_260_810);
const letters = 'abcd';
const randomWord = (): string =>
  Array.from({ length: rng.nextInt(1, 5) }, () => letters[rng.nextInt(0, letters.length)] as string).join('');

let trials = 0;
let queries = 0;
let firstFailure = '';

for (let t = 0; t < 25 && firstFailure === ''; t += 1) {
  const p = fresh();
  const start = [...new Set(Array.from({ length: rng.nextInt(1, 6) }, randomWord))];
  run(p, `build [${start.join(' ')}]`);
  const models: string[][] = [[...start]];
  trials += 1;

  for (let op = 0; op < 6 && firstFailure === ''; op += 1) {
    const from = rng.nextInt(0, models.length);
    const model = models[from] as string[];
    const word = randomWord();

    if (model.includes(word)) {
      if (run(p, `insert v${from} ${word}`).error?.code !== 'PRECONDITION_FAILED') {
        firstFailure = `re-inserting "${word}" should have been refused`;
      }
      continue;
    }
    if (run(p, `insert v${from} ${word}`).error !== null) { firstFailure = 'unexpected error'; break; }
    models.push([...model, word]);

    // Every version must hold exactly its own words, and count prefixes right.
    for (let v = 0; v < models.length && firstFailure === ''; v += 1) {
      const expected = (models[v] as string[]).slice().sort();
      for (const w of expected) {
        queries += 1;
        if (!has(p, v, w)) { firstFailure = `v${v} lost "${w}"`; break; }
      }
      for (const prefix of ['a', 'b', 'ab', 'cd', 'dddd']) {
        queries += 1;
        const want = expected.filter((w) => w.startsWith(prefix)).length;
        if (countOf(p, v, prefix) !== want) {
          firstFailure = `v${v} count "${prefix}": got ${countOf(p, v, prefix)}, expected ${want}`;
          break;
        }
      }
    }
  }
}

check('every version holds exactly its own words', firstFailure === '',
  firstFailure === '' ? `${trials} trials, ${queries} queries` : firstFailure);

/* ── 5b. Removal ───────────────────────────────────────────────────── */

console.log('\nremoval');

check('a word removed is a word gone', (() => {
  const p = fresh();
  run(p, 'build [cat car dog]');
  run(p, 'remove v0 car');
  return !has(p, 1, 'car') && has(p, 1, 'cat') && has(p, 1, 'dog');
})());

check('and the version it was removed from still has it', (() => {
  const p = fresh();
  run(p, 'build [cat car dog]');
  run(p, 'remove v0 car');
  return has(p, 0, 'car');
})());

check('removing a word that is not there is refused', (() => {
  const p = fresh();
  run(p, 'build [cat]');
  return run(p, 'remove v0 dog').error?.code === 'PRECONDITION_FAILED';
})());

check('a prefix of a stored word is not itself a word', (() => {
  // "ca" is on the path to "cat" but nothing ends there, so it cannot be
  // removed any more than it can be found.
  const p = fresh();
  run(p, 'build [cat]');
  return run(p, 'remove v0 ca').error?.code === 'PRECONDITION_FAILED';
})());

check('removing a word keeps the prefixes another word still needs', (() => {
  /*
   * "card" goes; "car" and "cat" stay. Only the final "d" was ever used by
   * "card" alone, so exactly one node should have been dropped and the rest of
   * the path rewritten.
   */
  const p = fresh();
  run(p, 'build [car card cat]');
  run(p, 'remove v0 card');
  return has(p, 1, 'car') && has(p, 1, 'cat') && !has(p, 1, 'card')
    && countOf(p, 1, 'car') === 1 && countOf(p, 1, 'ca') === 2;
})());

check('removing a word prunes the prefixes nothing needs', (() => {
  // "dog" shares nothing with "cat", so its whole path goes with it.
  const p = fresh();
  run(p, 'build [cat dog]');
  run(p, 'remove v0 dog');
  return countOf(p, 1, 'd') === 0 && countOf(p, 1, 'do') === 0 && countOf(p, 1, 'c') === 1
    && countOf(p, 0, 'd') === 1;
})(), 'and leaves the earlier version untouched');

check('a word that is a prefix of another leaves that other alone', (() => {
  const p = fresh();
  run(p, 'build [car card]');
  run(p, 'remove v0 car');
  return !has(p, 1, 'car') && has(p, 1, 'card') && countOf(p, 1, 'car') === 1;
})());

check('removing every word leaves an empty trie that still answers', (() => {
  const p = fresh();
  run(p, 'build [cat dog]');
  run(p, 'remove v0 cat');
  run(p, 'remove v1 dog');
  return countOf(p, 2, 'c') === 0 && countOf(p, 2, 'd') === 0 && !has(p, 2, 'cat')
    && run(p, 'remove v2 cat').error?.code === 'PRECONDITION_FAILED';
})());

check('nothing is allocated and then abandoned', (() => {
  // Pruning decides whether a node exists *before* it is written out; getting
  // that order wrong leaves one dead node per pruned letter.
  const p = fresh();
  run(p, 'build [cat car card dog doge]');
  run(p, 'remove v0 card');
  run(p, 'remove v1 doge');
  run(p, 'remove v2 dog');
  const g = p.getStructure();
  const kids = new Map<number, number[]>();
  for (const e of g.edges) {
    const list = kids.get(e.from as unknown as number) ?? [];
    list.push(e.to as unknown as number);
    kids.set(e.from as unknown as number, list);
  }
  const live = new Set<number>();
  const walk = (id: number): void => {
    if (live.has(id)) return;
    live.add(id);
    for (const k of kids.get(id) ?? []) walk(k);
  };
  for (const r of g.roots) walk(r as unknown as number);
  return g.nodes.every((n) => live.has(n.id as unknown as number));
})());

console.log('');
console.log('property test: insert and remove against a plain set');

/** Total words in a version. `count` needs a prefix, so sum over first letters. */
const totalOf = (inst: PluginInstance, v: number): number =>
  [...letters].reduce((sum, c) => sum + countOf(inst, v, c), 0);

const mixRng = createRng(20_261_211);
const mixWord = (): string =>
  Array.from({ length: mixRng.nextInt(1, 5) },
    () => letters[mixRng.nextInt(0, letters.length)] as string).join('');

let mixTrials = 0;
let mixQueries = 0;
let mixFailure = '';

for (let t = 0; t < 25 && mixFailure === ''; t += 1) {
  const p = fresh();
  const start = [...new Set(Array.from({ length: mixRng.nextInt(1, 7) }, mixWord))];
  run(p, `build [${start.join(' ')}]`);
  const models: string[][] = [[...start]];
  mixTrials += 1;

  for (let op = 0; op < 12 && mixFailure === ''; op += 1) {
    const from = mixRng.nextInt(0, models.length);
    const model = models[from] as string[];
    const word = mixWord();
    const removing = mixRng.nextInt(0, 2) === 0;

    if (removing) {
      if (!model.includes(word)) {
        if (run(p, `remove v${from} ${word}`).error?.code !== 'PRECONDITION_FAILED') {
          mixFailure = `removing absent "${word}" should have been refused`;
        }
        continue;
      }
      if (run(p, `remove v${from} ${word}`).error !== null) {
        mixFailure = `remove v${from} ${word} failed`;
        break;
      }
      models.push(model.filter((w) => w !== word));
    } else {
      if (model.includes(word)) continue;
      if (run(p, `insert v${from} ${word}`).error !== null) {
        mixFailure = `insert v${from} ${word} failed`;
        break;
      }
      models.push([...model, word]);
    }

    for (let v = 0; v < models.length && mixFailure === ''; v += 1) {
      const expected = (models[v] as string[]).slice().sort();
      // Every word that should be there, and the prefix counts that say
      // nothing extra is.
      for (const w of expected) {
        mixQueries += 1;
        if (!has(p, v, w)) { mixFailure = `v${v} lost "${w}"`; break; }
      }
      mixQueries += 1;
      if (totalOf(p, v) !== expected.length) {
        mixFailure = `v${v} total: got ${totalOf(p, v)}, expected ${expected.length}`;
        break;
      }
      for (const prefix of ['a', 'b', 'c', 'd', 'ab', 'ca', 'dd']) {
        mixQueries += 1;
        const want = expected.filter((w) => w.startsWith(prefix)).length;
        if (countOf(p, v, prefix) !== want) {
          mixFailure = `v${v} count "${prefix}": got ${countOf(p, v, prefix)}, expected ${want}`;
          break;
        }
      }
    }
  }
}

check('every version holds exactly its own words, through both operations',
  mixFailure === '',
  mixFailure === '' ? `${mixTrials} trials, ${mixQueries} queries` : mixFailure);

/* ── 6. Console session ────────────────────────────────────────────── */

console.log('\nconsole session:\n');
const session = fresh();
for (const line of ['build [cat car card dog]', 'count v0 ca', 'insert v0 care', 'remove v1 card', 'contains v2 card', 'compare v1 v2']) {
  const r = run(session, line);
  const out = r.error === null ? JSON.stringify(r.value) : `${r.error.code}: ${r.error.message}`;
  console.log(`      > ${line}\n        ${out}`);
}

console.log('\ncommands, generated from the plugin:\n');
for (const line of help(plugin.commands)) console.log(`      ${line}`);

console.log(`\n${failures === 0 ? 'all checks passed' : `${failures} FAILED`}\n`);
process.exitCode = failures === 0 ? 0 : 1;
