/**
 * Checks the app's engine wiring without a browser.
 *
 *     node apps/web/src/engine.check.ts
 *
 * `engine.ts` deliberately touches no DOM API, which is what makes this
 * possible - and is the same property that keeps the event log out of React.
 */

import {
  classify, decodeSimulation, describeEvent, encodeSimulation, fingerprint, type NodeId,
} from '@algoverse/core';
import { budgetOf, judge, targetOf } from '@algoverse/plugin-sdk';
import { PLUGINS, Session } from './engine.ts';
import { computeDiff } from './diff.ts';
import { chartGeometry, measurePlugin } from './complexity.ts';

let failures = 0;
const check = (name: string, ok: boolean, detail = ''): void => {
  if (!ok) failures += 1;
  console.log(`  ${ok ? 'pass' : 'FAIL'}  ${name}${detail ? `  ${detail}` : ''}`);
};

const segTree = PLUGINS.find((p) => p.meta.id === 'persistent-segment-tree');
const stackPlugin = PLUGINS.find((p) => p.meta.id === 'stack');
if (segTree === undefined || stackPlugin === undefined) throw new Error('plugins missing');

/* ── Running commands ──────────────────────────────────────────────── */

console.log('\nsession');

const s = new Session(segTree);
check('starts empty', s.view().scene.nodes.length === 0 && s.playback.length === 0);

s.run('build [3 1 4 1 5 9 2 6]');
check('build populates the scene', s.view().scene.nodes.length === 15,
  `${s.view().scene.nodes.length} nodes`);
check('playback jumps to the end after a command', s.playback.step === s.playback.length,
  `${s.playback.step}/${s.playback.length}`);

s.run('update v0 3 10');
s.run('update v1 6 7');
check('two updates add 8 nodes', s.view().scene.nodes.length === 23,
  `${s.view().scene.nodes.length} nodes`);
check('statistics accumulate', s.stats.versions === 3 && s.stats.updates === 2,
  `${s.stats.versions} versions, ${s.stats.updates} writes`);
check('marks record one boundary per command', s.playback.marks.length === 3,
  s.playback.marks.map((m) => m.label).join(' | '));

s.run('query v1 2 5');
check('a query records its answer',
  (s.history[s.history.length - 1] as { text: string }).text.includes('"sum":19'),
  (s.history[s.history.length - 1] as { text: string }).text);

/* ── Errors ────────────────────────────────────────────────────────── */

console.log('\nerrors');

s.run('query v9 0 1');
const bad = s.history[s.history.length - 1];
check('a bad command is recorded, not thrown', bad?.ok === false && bad.error?.code === 'UNKNOWN_VERSION');
check('the hint survives to the console', (bad?.error?.hint ?? '').includes('v0'), bad?.error?.hint ?? '');

s.run('updat v0 1 2');
const typo = s.history[s.history.length - 1];
check('a parse error carries a span to underline',
  typo?.error?.code === 'UNKNOWN_COMMAND' && typo.error.span !== undefined,
  typo?.error?.span === undefined ? '' : `[${typo.error.span[0]},${typo.error.span[1]}]`);
check('a failed command adds no events', s.playback.length === s.playback.marks[3]?.index,
  `${s.playback.length} events`);

/* ── Scrubbing ─────────────────────────────────────────────────────── */

console.log('\nscrubbing');

s.playback.first();
check('rewinding to zero empties the canvas', s.view().scene.nodes.length === 0);
s.playback.nextMark();
check('one operation forward shows the built tree', s.view().scene.nodes.length === 15,
  `${s.view().scene.nodes.length} nodes`);
s.playback.last();
check('returning to the end restores every node', s.view().scene.nodes.length === 23);

check('nodes never move while scrubbing a fixed log', (() => {
  const seen = new Map<NodeId, string>();
  for (let step = 0; step <= s.playback.length; step += 1) {
    s.playback.seek(step);
    for (const n of s.view().scene.nodes) {
      const at = `${n.x},${n.y}`;
      const before = seen.get(n.node.id);
      if (before !== undefined && before !== at) return false;
      seen.set(n.node.id, at);
    }
  }
  return true;
})(), `${s.playback.length + 1} steps`);

check('the canvas holds every node at every step, and says which are absent', (() => {
  /*
   * What makes the app able to animate at all. The scene is what exists now;
   * the canvas is everything that ever exists, at the same coordinates, so a
   * node leaving stays in the document and can be faded instead of being
   * unmounted. The two have to agree exactly: present plus off is the canvas,
   * and nothing is in both.
   */
  const whole = (() => { s.playback.last(); return s.view().canvas.nodes.length; })();
  for (let step = 0; step <= s.playback.length; step += 1) {
    s.playback.seek(step);
    const v = s.view();
    if (v.canvas.nodes.length !== whole) return false;
    const present = new Set(v.scene.nodes.map((n) => n.node.id));
    const off = new Set(v.off);
    if (present.size + off.size !== whole) return false;
    for (const id of off) if (present.has(id)) return false;
    // And the canvas is drawn on the same sheet as the scene, or the two would
    // not line up when one is swapped for the other.
    if (v.canvas.width !== v.scene.width || v.canvas.height !== v.scene.height) return false;
  }
  return true;
})(), `${s.playback.length + 1} steps, every one accounting for all its nodes`);

check('at step zero the canvas is full and all of it is off', (() => {
  // The case that proves nothing is being unmounted: nothing is present, and
  // yet there is still a whole picture to fade out.
  s.playback.first();
  const v = s.view();
  return v.scene.nodes.length === 0 && v.off.length === v.canvas.nodes.length
    && v.canvas.nodes.length > 0;
})(), 'a full canvas with nothing on it');

check('edges are dropped when either end is absent', (() => {
  for (let step = 0; step <= s.playback.length; step += 1) {
    s.playback.seek(step);
    const v = s.view();
    const present = new Set(v.scene.nodes.map((n) => n.node.id));
    if (v.scene.edges.some((e) => !present.has(e.from) || !present.has(e.to))) return false;
  }
  return true;
})());

s.playback.last();
check('the inspector can read a node from the replayed state', (() => {
  const state = s.view().state;
  const first = [...state.nodes.keys()][0];
  return first !== undefined && state.nodes.get(first)?.slot !== undefined;
})());

/* ── Version comparison ────────────────────────────────────────────── */

console.log('\ncompare');

s.playback.last();
const versions = s.view().state.versions;
check('the replayed scene exposes three versions', versions.length === 3, `${versions.length}`);

const d01 = computeDiff(s.view().state, s.layoutHint, 0, 1);
check('v0 vs v1 shares everything off the update path',
  d01?.diff.shared.length === 11 && d01.diff.onlyA.length === 4 && d01.diff.onlyB.length === 4,
  d01 === null ? '' : `${d01.diff.shared.length} shared, ${d01.diff.onlyA.length} only v0, ${d01.diff.onlyB.length} only v1`);
check('an update reuses most of the previous version',
  Math.round((d01?.diff.sharedRatio ?? 0) * 100) === 73,
  `${Math.round((d01?.diff.sharedRatio ?? 0) * 100)}% of v1 reused`);
check('exactly log2(8)+1 nodes are new per update', d01?.diff.onlyB.length === 4);
check('shared nodes read as primary, differing as secondary', (() => {
  if (d01 === null) return false;
  const shared = d01.diff.shared[0];
  const only = d01.diff.onlyB[0];
  return shared !== undefined && only !== undefined
    && d01.emphasis.get(shared) === 'primary' && d01.emphasis.get(only) === 'secondary';
})());
check('v0 vs v2 shares less than v0 vs v1', (() => {
  const d02 = computeDiff(s.view().state, s.layoutHint, 0, 2);
  return d02 !== null && d01 !== null && d02.diff.sharedRatio < d01.diff.sharedRatio;
})());
check('the console command agrees with the view', (() => {
  s.run('compare v0 v1');
  const text = (s.history[s.history.length - 1] as { text: string }).text;
  return text.includes('"shared":11') && text.includes('"sharedPercent":73');
})(), (s.history[s.history.length - 1] as { text: string }).text);

check('a structure with no versions offers no comparison', (() => {
  const noHistory = new Session(stackPlugin);
  noHistory.run('push 1');
  return noHistory.view().state.versions.length === 0;
})());

/* ── Event descriptions ────────────────────────────────────────────── */

console.log('\nstatus line');

check('every event kind produces a description', (() => {
  s.playback.first();
  for (let step = 1; step <= s.playback.length; step += 1) {
    s.playback.seek(step);
    if (describeEvent(s.currentEvent()).length === 0) return false;
  }
  return true;
})());
check('step zero reads as ready', (() => { s.playback.first(); return describeEvent(s.currentEvent()) === 'ready'; })());

/* ── Explanations ──────────────────────────────────────────────────── */

console.log('\nexplanations');

check('every step explains itself', (() => {
  for (let step = 0; step <= s.playback.length; step += 1) {
    s.playback.seek(step);
    if (s.explanation().trim().length === 0) return false;
  }
  return true;
})(), `${s.playback.length + 1} steps`);

check('explanations are deterministic', (() => {
  s.playback.seek(20);
  const first = s.explanation();
  s.playback.first();
  s.playback.seek(20);
  return s.explanation() === first;
})());

check('an explanation cites the command that caused it', (() => {
  // Find the first node copied by the second update and check it names index 6.
  for (let step = 1; step <= s.playback.length; step += 1) {
    s.playback.seek(step);
    const e = s.currentEvent();
    if (e?.kind === 'NodeAllocated' && e.origin === 2 && e.role === 'internal') {
      return s.explanation().includes('index 6');
    }
  }
  return false;
})());

check('sharing is explained where it happens', (() => {
  for (let step = 1; step <= s.playback.length; step += 1) {
    s.playback.seek(step);
    if (s.currentEvent()?.kind === 'NodeReused') {
      return s.explanation().toLowerCase().includes('instead of copying');
    }
  }
  return false;
})());

// Regression: a node wholly outside the query range is not "partly overlapping",
// and a leaf has no children to descend into.
check('a disjoint range is not described as overlapping', (() => {
  const q = new Session(segTree);
  q.run('build [3 1 4 1 5 9 2 6]');
  q.run('query v0 2 5');
  const said: string[] = [];
  for (let step = 1; step <= q.playback.length; step += 1) {
    q.playback.seek(step);
    if (q.currentEvent()?.kind === 'NodeVisited') said.push(q.explanation());
  }
  const outside = said.filter((t) => t.includes('lies outside'));
  return outside.length === 3 && !outside.some((t) => t.includes('descend'));
})());

check('a query explains why the descent stopped', (() => {
  const q = new Session(segTree);
  q.run('build [3 1 4 1 5 9 2 6]');
  q.run('query v0 2 5');
  for (let step = q.playback.marks[0]?.index ?? 0; step <= q.playback.length; step += 1) {
    q.playback.seek(step);
    if (q.currentEvent()?.kind === 'NodeVisited' && q.explanation().includes('stops here')) return true;
  }
  return false;
})());

check('the other plugin explains in its own terms', (() => {
  const st = new Session(stackPlugin);
  st.run('push 3');
  st.run('push 7');
  st.playback.last();
  const said: string[] = [];
  for (let step = 1; step <= st.playback.length; step += 1) {
    st.playback.seek(step);
    said.push(st.explanation());
  }
  return said.some((t) => t.includes('goes on top'))
    && said.some((t) => t.includes('a stack is a chain'))
    && !said.some((t) => t.toLowerCase().includes('version'));
})());

check('a plugin without an explainer still describes events', (() => {
  // Omit the key rather than setting it undefined: exactOptionalPropertyTypes
  // treats those as different, and the contract means "absent".
  const { explain, ...bare } = stackPlugin;
  const b = new Session(bare);
  b.run('push 5');
  b.playback.seek(1);
  return b.explanation() === describeEvent(b.currentEvent());
})());

/* ── Save and load ─────────────────────────────────────────────────── */

console.log('\nsave and load');

const saved = new Session(segTree);
for (const line of ['build [3 1 4 1 5 9 2 6]', 'update v0 3 10', 'update v1 6 7', 'query v1 2 5']) {
  saved.run(line);
}
const file = saved.toFile();

check('the file records the script, not the structure', file.commands.length === 4,
  `${file.commands.length} commands, ${encodeSimulation(file).length} characters encoded`);
check('the file names its plugin and seed',
  file.pluginId === 'persistent-segment-tree' && file.seed === 1);

const reopened = Session.load(file, PLUGINS);
check('loading succeeds without warning', !('code' in reopened) && reopened.warning === null,
  'code' in reopened ? reopened.message : (reopened.warning ?? 'clean'));

if (!('code' in reopened)) {
  const back = reopened.session;
  check('the whole timeline comes back, not just the final state',
    back.playback.length === saved.playback.length,
    `${back.playback.length} events`);
  check('marks survive, so a loaded run still steps by operation',
    back.playback.marks.length === saved.playback.marks.length);
  check('the structure is identical',
    JSON.stringify(back.view().state.nodes.size) === JSON.stringify(saved.view().state.nodes.size)
    && back.view().state.versions.length === saved.view().state.versions.length);
  check('statistics are rebuilt',
    JSON.stringify(back.stats) === JSON.stringify(saved.stats));
  check('a loaded simulation scrubs to identical intermediate states', (() => {
    for (let step = 0; step <= saved.playback.length; step += 1) {
      saved.playback.seek(step);
      back.playback.seek(step);
      if (fingerprint(saved.view().state) !== fingerprint(back.view().state)) return false;
    }
    return true;
  })(), `${saved.playback.length + 1} steps`);
  check('explanations survive the round trip', (() => {
    saved.playback.seek(37);
    back.playback.seek(37);
    return saved.explanation() === back.explanation() && saved.explanation().length > 20;
  })());
  saved.playback.last();
}

check('a failed command is not saved', (() => {
  const withError = new Session(segTree);
  withError.run('build [1 2 3 4]');
  withError.run('query v9 0 1');
  withError.run('nonsense');
  return withError.toFile().commands.length === 1;
})());

check('an unknown plugin is refused with a useful message', (() => {
  const alien = { ...file, pluginId: 'red-black-tree' };
  const r = Session.load(alien, PLUGINS);
  return 'code' in r && r.message.includes('red-black-tree') && (r.hint ?? '').includes('stack');
})());

check('a digest mismatch warns but still opens', (() => {
  const tampered = { ...file, digest: 'deadbeef' };
  const r = Session.load(tampered, PLUGINS);
  return !('code' in r) && r.warning !== null && r.warning.includes('changed since');
})());

check('a save with no digest loads cleanly', (() => {
  const r = Session.load({ ...file, digest: null }, PLUGINS);
  return !('code' in r) && r.warning === null;
})());

check('the round trip survives encoding', (() => {
  const decoded = decodeSimulation(encodeSimulation(file));
  if (!decoded.ok) return false;
  const r = Session.load(decoded.file, PLUGINS);
  return !('code' in r) && r.session.playback.length === saved.playback.length;
})());

check('the other plugin round-trips too', (() => {
  const st = new Session(stackPlugin);
  for (const line of ['push 3', 'push 7', 'pop', 'push 9']) st.run(line);
  const r = Session.load(st.toFile(), PLUGINS);
  return !('code' in r) && r.warning === null
    && r.session.view().scene.nodes.length === st.view().scene.nodes.length;
})());

/* ── Measured complexity ───────────────────────────────────────────── */

console.log('\nmeasured complexity');

for (const plugin of PLUGINS) {
  const report = measurePlugin(plugin);
  if (report === null) { check(`${plugin.meta.id} declares a benchmark`, false); continue; }
  const fit = report.declaredFit;
  if (fit === null) {
    // Two variables cannot be fitted against one axis, so there is nothing to
    // agree or disagree with. Saying so beats failing, and beats passing.
    console.log(`  skip  ${plugin.meta.id}: ${report.command} declares ` +
      `${report.declared ?? '?'}, which is not a single-variable bound; ` +
      `measures O(${report.bestFit.growth.label})`);
    continue;
  }
  check(
    `${plugin.meta.id}: ${report.command} declares ${report.declared ?? '?'}, measures O(${report.bestFit.growth.label})`,
    report.agrees,
    `R² ${fit.rSquared.toFixed(4)}, constant ${fit.constant.toFixed(2)}`,
  );
}

console.log('');
console.log('measured memory');

/*
 * The other half of the pair deviation 8 describes: a declared bound and a
 * measured one, for the resource a persistent structure actually trades in.
 * Only the commands that write anything have a curve - a query allocates
 * nothing, and a row of zeros fits every class equally.
 */
let spaceChecked = 0;
for (const plugin of PLUGINS) {
  const report = measurePlugin(plugin);
  if (report === null || report.space === null) continue;
  const space = report.space;
  if (space.declaredGrowth === null) {
    console.log(`  skip  ${plugin.meta.id}: ${report.command} writes ` +
      `O(${space.bestFit.growth.label}) but declares no memory bound`);
    continue;
  }
  spaceChecked += 1;
  check(
    `${plugin.meta.id}: ${report.command} writes ${space.declared ?? '?'}, ` +
    `measures O(${space.bestFit.growth.label})`,
    space.agrees,
    space.declaredFit === null ? '' : `R² ${space.declaredFit.rSquared.toFixed(4)}`,
  );
}
check('at least one structure measures what it writes', spaceChecked > 0,
  `${spaceChecked} measured`);

check('a command that writes nothing reports no memory curve', (() => {
  // Every query here allocates nothing, and inventing a flat curve for it
  // would be a confident claim about a measurement nobody made.
  const tree = measurePlugin(segTree);
  return tree !== null && tree.command === 'query' && tree.space === null;
})());

check('a declared memory bound reaches the command help', (() => {
  const lines = PLUGINS.flatMap((p) => p.commands)
    .filter((c) => c.space !== undefined).length;
  return lines > 0;
})(), `${PLUGINS.flatMap((p) => p.commands).filter((c) => c.space !== undefined).length} commands declare one`);

console.log('');
check('every benchmark runs every probe it asks for', (() => {
  /*
   * `skipped` above zero means a plugin's own benchmark no longer parses or no
   * longer executes against it - a setup command that was renamed, a probe
   * that walks off the end of a structure it used to fit. The curve still
   * draws, from fewer points, and looks exactly like a real measurement. This
   * is the only thing that notices.
   */
  const broken = PLUGINS
    .map((p) => ({ id: p.meta.id, report: measurePlugin(p) }))
    .filter((r) => (r.report?.skipped ?? 0) > 0);
  if (broken.length > 0) {
    console.log(`        ${broken.map((b) => `${b.id}: ${b.report?.skipped ?? 0}`).join(', ')}`);
  }
  return broken.length === 0;
})(), `${PLUGINS.length} benchmarks, nothing skipped`);

check('measurement is deterministic', (() => {
  const a = measurePlugin(PLUGINS[0] as typeof PLUGINS[number]);
  const b = measurePlugin(PLUGINS[0] as typeof PLUGINS[number]);
  return JSON.stringify(a?.samples) === JSON.stringify(b?.samples);
})());

check('cost grows with size where it should', (() => {
  const tree = measurePlugin(segTree);
  if (tree === null) return false;
  return tree.samples.every((s, i) => i === 0 || s.cost > (tree.samples[i - 1] as { cost: number }).cost);
})());

check('a constant-time command does not grow at all', (() => {
  const st = measurePlugin(stackPlugin);
  if (st === null) return false;
  return new Set(st.samples.map((s) => s.cost)).size === 1;
})());

check('the BIT prefix walk is exactly log2(n)', (() => {
  const bit = PLUGINS.find((p) => p.meta.id === 'persistent-bit');
  const r = bit === undefined ? null : measurePlugin(bit);
  if (r === null) return false;
  return r.samples.every((s) => s.cost === Math.log2(s.n));
})(), 'the cleanest curve in the project');

// Regression: an axis whose top tick sits below the peak draws points above
// the plot area, which no colour or data check would notice.
check('every chart fits inside its plot area', (() => {
  const box = { width: 720, height: 340, top: 46, right: 26, bottom: 46, left: 56 };
  for (const plugin of PLUGINS) {
    const r = measurePlugin(plugin);
    if (r === null) continue;
    const g = chartGeometry(r, box);
    const points = [...g.measured, ...g.predicted];
    const top = g.ticks[g.ticks.length - 1] ?? 0;
    const peak = Math.max(...r.samples.map((x) => x.cost), ...(r.declaredFit?.predicted ?? [0]));
    if (top < peak) return false;
    if (points.some((pt) => pt.y < box.top - 0.5 || pt.y > box.height - box.bottom + 0.5)) return false;
    if (points.some((pt) => pt.x < box.left - 0.5 || pt.x > box.width - box.right + 0.5)) return false;
  }
  return true;
})(), `${PLUGINS.length} plugins`);

check('the x axis is evenly spaced, which is what makes it logarithmic', (() => {
  const r = measurePlugin(segTree);
  if (r === null) return false;
  const g = chartGeometry(r, { width: 720, height: 340, top: 46, right: 26, bottom: 46, left: 56 });
  const gaps = g.measured.slice(1).map((pt, i) => pt.x - (g.measured[i] as { x: number }).x);
  return gaps.every((d) => Math.abs(d - (gaps[0] as number)) < 1e-6);
})());

check('a wrong declaration would be caught', (() => {
  // Fitting the segment tree's logarithmic query against a linear curve must
  // score badly, or the check above proves nothing.
  const tree = measurePlugin(segTree);
  if (tree === null) return false;
  const linear = classify(tree.samples).find((f) => f.growth.label === 'n');
  return (linear?.rSquared ?? 1) < 0.9;
})());

/* ── The other plugin ──────────────────────────────────────────────── */

console.log('\nsecond plugin');

const t = new Session(stackPlugin);
for (const line of ['push 3', 'push 7', 'pop']) t.run(line);
check('the same session drives a different structure', t.view().scene.nodes.length === 1,
  `${t.view().scene.nodes.length} node`);
check('deleted nodes leave the canvas', (() => {
  t.playback.seek(t.playback.marks[1]?.index ?? 0);
  return t.view().scene.nodes.length === 2;
})());
check('its commands differ from the first plugin',
  t.plugin.commands.map((c) => c.name).join(',') === 'push,pop,peek',
  t.plugin.commands.map((c) => c.name).join(','));

/* ── Quiz ──────────────────────────────────────────────────────────── */

console.log('\nquiz');

const quizzed = new Session(segTree);
quizzed.run('build [3 1 4 1 5 9 2 6]');
quizzed.run('update v0 3 10');
quizzed.run('query v1 2 6');
const questions = quizzed.quiz(10);
check('a session yields a full quiz', questions.length === 10, `${questions.length} questions`);
check('every question is asked about a step that exists',
  questions.every((q) => q.step >= 0 && q.step < quizzed.playback.length));
check('a visit question names a node already on screen at that step', questions.every((q) => {
  if (q.kind !== 'next-visit') return true;
  quizzed.playback.seek(q.step);
  return quizzed.view().state.nodes.has(q.answer);
}));
check('another attempt varies the wrong answers, not the steps', (() => {
  const again = quizzed.quiz(10, 1);
  return again.map((q) => q.step).join() === questions.map((q) => q.step).join();
})());
check('an empty session has nothing to ask', new Session(segTree).quiz(10).length === 0);
check('every plugin can be quizzed after its own benchmark setup', (() => {
  for (const p of PLUGINS) {
    const setup = p.benchmark?.setup(8);
    if (setup === undefined) continue;
    const session = new Session(p);
    for (const line of setup) session.run(line);
    for (const line of p.benchmark?.probes(8).slice(0, 2) ?? []) session.run(line);
    if (session.quiz(10).length === 0) return false;
  }
  return true;
})());

/* ── Challenges ────────────────────────────────────────────────────── */

console.log('\nchallenges');

/** Plays a challenge the way the app does: a fresh session, the player's commands, a verdict. */
function play(pluginId: string, challengeId: string, lines: readonly string[]): string {
  const plugin = PLUGINS.find((p) => p.meta.id === pluginId);
  const challenge = plugin?.challenges?.find((c) => c.id === challengeId);
  if (plugin === undefined || challenge === undefined) return 'missing';
  const target = targetOf(plugin, challenge);
  if (!target.ok) return 'unbuildable';
  const session = new Session(plugin);
  for (const line of lines) session.run(line);
  return judge(target.structure, session.structure(), session.script.length, budgetOf(challenge)).state;
}

check('a BST target is met by its own insertion order',
  play('persistent-bst', 'bst-balanced', ['build [4 2 6 1 3 5 7]']) === 'solved');
check('and by a different order with the same shape',
  play('persistent-bst', 'bst-balanced', ['build [4 6 2 7 5 3 1]']) === 'solved');
check('but not by the same keys in sorted order',
  play('persistent-bst', 'bst-balanced', ['build [1 2 3 4 5 6 7]']) === 'out-of-moves');
check('an AVL target is met by an order the plugin never used',
  play('persistent-avl', 'avl-perfect', ['build [4 2 6 1 3 5 7]']) === 'solved');
check('a history challenge needs the history, not just the last tree',
  play('persistent-bst', 'bst-history', ['build [5 8 6]']) === 'playing');
check('and accepts the history built another way',
  play('persistent-bst', 'bst-history', ['build [5 8 2]', 'insert v0 6', 'erase v1 2']) === 'solved');
check('matching after the budget is spent does not count',
  play('persistent-avl', 'avl-perfect', ['build [1 2]', 'insert v0 3']) === 'out-of-moves');
check('a rejected command does not use up the budget',
  play('persistent-bst', 'bst-balanced', ['insert v9 1', 'build [4 2 6 1 3 5 7]']) === 'solved');
check('every declared challenge starts unsolved', PLUGINS.every((p) => (p.challenges ?? []).every(
  (c) => play(p.meta.id, c.id, []) === 'playing',
)));

console.log(`\n${failures === 0 ? 'all checks passed' : `${failures} FAILED`}\n`);
process.exitCode = failures === 0 ? 0 : 1;
