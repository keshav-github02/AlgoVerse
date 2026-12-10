/**
 * Does the application actually render? Run directly:
 *
 *     node apps/web/src/render.check.ts
 *
 * Everything else here checks the engine: the log, the reducer, the layout,
 * the plugins. None of it would notice a component that throws, a hook called
 * conditionally, or a panel that quietly renders nothing - and those are the
 * failures that turn the whole product into a blank page.
 *
 * So this one builds the component tree for real and reads the markup. It is
 * the only check that needs a bundler, because the tree is TSX and `node` does
 * not strip JSX. Vite is already the application's build tool, so it is Vite
 * that does it rather than a second one.
 *
 * Effects do not run during a server render, which is what makes this cheap:
 * no DOM is needed, only the handful of browser globals the engine reads while
 * deciding its initial state.
 */

import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'vite';

const here = resolve(fileURLToPath(import.meta.url), '..');
const app = resolve(here, '..');

let failures = 0;
const check = (name: string, ok: boolean, detail = ''): void => {
  if (!ok) failures += 1;
  console.log(`  ${ok ? 'pass' : 'FAIL'}  ${name}${detail === '' ? '' : `  ${detail}`}`);
};

/**
 * A session restored from local storage, so the canvas has something on it.
 * A blank application renders "nothing built yet", which proves the shell and
 * nothing below it - and the part worth proving is the part that draws.
 */
const ENTRY = `
import { createElement } from 'react';
import { renderToString } from 'react-dom/server';
import { SIMULATION_SCHEMA, encodeSimulation } from '@algoverse/core';
// Imported statically: nothing in the application reads a browser global while
// its modules are being evaluated, only while one is being rendered.
import { App } from './src/App.tsx';

const store = new Map();
const storage = {
  getItem: (k) => store.get(k) ?? null,
  setItem: (k, v) => { store.set(k, v); },
  removeItem: (k) => { store.delete(k); },
};
globalThis.window = {
  location: { href: 'http://localhost/', search: '', hash: '' },
  localStorage: storage,
  addEventListener() {}, removeEventListener() {},
};
globalThis.localStorage = storage;
globalThis.history = { replaceState() {} };
globalThis.atob = (b) => Buffer.from(b, 'base64').toString('binary');
globalThis.btoa = (b) => Buffer.from(b, 'binary').toString('base64');

store.set('algoverse:autosave', encodeSimulation({
  schemaVersion: SIMULATION_SCHEMA,
  pluginId: 'persistent-segment-tree',
  seed: 1,
  commands: ['build [3 1 4 1 5]', 'update v0 2 9', 'query v1 1 4'],
  digest: null,
}));

// An element, not a call: calling the component directly leaves React with no
// dispatcher and the first hook throws.
export const html = renderToString(createElement(App));
`;

/*
 * Both the entry and the bundle have to sit inside the application: the entry
 * so its workspace imports resolve, the bundle so `react-dom` does when Node
 * loads it. `.jsx` rather than `.tsx` keeps the entry out of the typecheck,
 * whose `include` is `src` and the Vite config. Both are removed either way.
 */
const out = join(app, '.render-out');
const entry = join(app, '.render-entry.jsx');
mkdirSync(out, { recursive: true });
writeFileSync(entry, ENTRY, 'utf8');

let html = '';
try {
  await build({
    root: app,
    logLevel: 'error',
    build: {
      ssr: entry,
      // Node, not a browser: no downlevelling, and no chunk splitting to
      // reassemble before it can be imported.
      target: 'esnext',
      outDir: out,
      emptyOutDir: false,
      write: true,
      // The application's three-way chunk split is a browser-cache decision
      // and is simply carried along here; the pieces land beside the entry and
      // Node imports them relatively.
      rollupOptions: { output: { entryFileNames: 'bundle.mjs' } },
    },
  });
  const loaded = await import(pathToFileURL(join(out, 'bundle.mjs')).href) as { html: string };
  html = loaded.html;
} finally {
  rmSync(entry, { force: true });
  rmSync(out, { recursive: true, force: true });
}

console.log(`\nthe application renders  ${html.length} characters\n`);

const lower = html.toLowerCase();
const has = (needle: string): boolean => lower.includes(needle.toLowerCase());

check('it rendered anything at all', html.length > 1000);

for (const panel of ['AlgoVerse', 'Structures', 'Commands', 'Canvas', 'Console', 'Explanation',
  'Inspector', 'Statistics']) {
  check(`the ${panel} panel is there`, has(`>${panel}<`) || has(panel));
}

console.log('');
console.log('the canvas');

check('the structure is drawn', has('av-nodes') && has('av-edges'));
check('and has nodes in it', (html.match(/class="av-node[ "]/g) ?? []).length > 1,
  `${(html.match(/class="av-node[ "]/g) ?? []).length} nodes`);
check('every node is a list item',
  (html.match(/role="listitem"/g) ?? []).length === (html.match(/class="av-node[ "]/g) ?? []).length);
check('the groups between the list and its items are presentational',
  (html.match(/role="presentation"/g) ?? []).length === 4);
check('exactly one node is in the tab order',
  (html.match(/tabindex="0"/g) ?? []).length === 1,
  'a roving tabindex, not six hundred tab stops');
check('the rest are reachable only by arrow key',
  (html.match(/tabindex="-1"/g) ?? []).length > 0);
check('the camera controls are there', has('Zoom in') && has('Zoom out') && has('>fit<'));
check('provenance is marked without colour', has('av-pip'),
  'this session has two generations, so the pips have to show');

console.log('');
console.log('the panels have content, not just headings');

check('the command list is generated from the plugin', has('build [values...]'));
check('the console shows what was run', has('build [3 1 4 1 5]'));
check('the statistics are filled in', has('Live nodes') && has('Copied'));
check('an explanation is shown for the step', has('step '));
check('the playback controls are there', has('aria-label="Next step"') && has('aria-label="Step"'));

console.log(`\n${failures === 0 ? 'all checks passed' : `${failures} FAILED`}\n`);
process.exitCode = failures === 0 ? 0 : 1;
