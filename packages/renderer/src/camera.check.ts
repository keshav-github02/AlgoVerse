/**
 * Checks the camera. Run directly:
 *
 *     node packages/renderer/src/camera.check.ts
 *
 * A camera is easy to write and easy to get subtly wrong: zoom that drifts off
 * its anchor, a clamp that lets the scene escape, a fit that is not reversible.
 * Each of those is invisible in a screenshot and obvious in arithmetic, so the
 * arithmetic is what is checked here.
 */

import type { PositionedScene } from '@algoverse/core';
import {
  MAX_ZOOM, MIN_ZOOM, ZOOM_STEP,
  centreOn, clampCamera, contains, fit, overlap, pan, viewBox, zoomBy,
} from './camera.ts';

let failures = 0;
const check = (name: string, ok: boolean, detail = ''): void => {
  if (!ok) failures += 1;
  console.log(`  ${ok ? 'pass' : 'FAIL'}  ${name}${detail === '' ? '' : `  ${detail}`}`);
};
const near = (a: number, b: number, tolerance = 1e-6): boolean => Math.abs(a - b) <= tolerance;

/** Only width and height matter here, so the node and edge lists stay empty. */
const sceneOf = (width: number, height: number): PositionedScene =>
  ({ nodes: [], edges: [], width, height });

const WIDE = sceneOf(7476, 900);
const SMALL = sceneOf(222, 252);
const VIEW = { width: 900, height: 600 };

console.log('\nfitting');

check('fit centres the scene', (() => {
  const c = fit(WIDE, VIEW);
  return near(c.x, WIDE.width / 2) && near(c.y, WIDE.height / 2);
})());

check('fit on a scene wider than the viewport zooms out', (() => {
  const c = fit(WIDE, VIEW);
  // The whole 7 476px has to be inside 900px of viewport.
  return c.zoom < 1 && WIDE.width * c.zoom <= VIEW.width + 1e-6;
})(), `zoom ${fit(WIDE, VIEW).zoom.toFixed(3)} on a ${WIDE.width}px scene`);

check('fit never magnifies a small scene past 1', fit(SMALL, VIEW).zoom === 1,
  'every structure opens at the same scale, so two of them compare');

check('fit stays inside the zoom range', (() => {
  const huge = fit(sceneOf(1e6, 1e6), VIEW);
  return huge.zoom >= MIN_ZOOM && huge.zoom <= MAX_ZOOM;
})());

check('fit survives a viewport that has not been measured yet', (() => {
  const c = fit(WIDE, { width: 0, height: 0 });
  return Number.isFinite(c.x) && Number.isFinite(c.y) && c.zoom === 1;
})(), 'a layout pass can run before the element has a size');

console.log('');
console.log('the viewBox it produces');

check('a viewBox at zoom 1 is the viewport, centred', (() => {
  const box = viewBox({ x: 100, y: 50, zoom: 1 }, { width: 200, height: 100 });
  return box === '0 0 200 100';
})(), viewBox({ x: 100, y: 50, zoom: 1 }, { width: 200, height: 100 }));

check('zooming in halves what the viewBox covers', (() => {
  const box = viewBox({ x: 100, y: 50, zoom: 2 }, { width: 200, height: 100 });
  return box === '50 25 100 50';
})());

check('a fitted camera frames the whole scene', (() => {
  const c = fit(WIDE, VIEW);
  const [x, y, w, h] = viewBox(c, VIEW).split(' ').map(Number) as [number, number, number, number];
  return x <= 0.01 && y <= 0.01 && w >= WIDE.width - 0.01 && h >= WIDE.height - 0.01;
})());

console.log('');
console.log('zooming about a point');

check('zoom holds the anchor still', (() => {
  /*
   * The property that makes wheel zoom feel like a camera: whatever is under
   * the pointer stays under the pointer. Written out, the scene point beneath
   * a viewport point must be the same before and after.
   */
  const viewport = { width: 800, height: 400 };
  const before = { x: 400, y: 200, zoom: 1 };
  const anchor = { x: 700, y: 50 };
  const sceneAt = (c: typeof before): readonly [number, number] => [
    c.x + (anchor.x - viewport.width / 2) / c.zoom,
    c.y + (anchor.y - viewport.height / 2) / c.zoom,
  ];
  const [ax, ay] = sceneAt(before);
  const after = zoomBy(before, 2, anchor, sceneOf(10000, 10000), viewport);
  const [bx, by] = sceneAt(after);
  return near(ax, bx, 1e-6) && near(ay, by, 1e-6);
})(), 'the point under the pointer does not move');

check('zooming about the centre moves nothing but the zoom', (() => {
  const viewport = { width: 800, height: 400 };
  const before = { x: 400, y: 200, zoom: 1 };
  const after = zoomBy(before, 2, { x: 400, y: 200 }, sceneOf(10000, 10000), viewport);
  return near(after.x, before.x) && near(after.y, before.y) && near(after.zoom, 2);
})());

check('zoom cannot pass its limits', (() => {
  const scene = sceneOf(1000, 1000);
  let c = { x: 500, y: 500, zoom: 1 };
  for (let i = 0; i < 50; i += 1) c = zoomBy(c, ZOOM_STEP, { x: 0, y: 0 }, scene, VIEW);
  const high = c.zoom;
  for (let i = 0; i < 100; i += 1) c = zoomBy(c, 1 / ZOOM_STEP, { x: 0, y: 0 }, scene, VIEW);
  return near(high, MAX_ZOOM) && near(c.zoom, MIN_ZOOM);
})(), `clamped to ${MIN_ZOOM}..${MAX_ZOOM}`);

check('a zoom that changes nothing returns the same camera', (() => {
  const c = { x: 500, y: 500, zoom: MAX_ZOOM };
  return zoomBy(c, 2, { x: 0, y: 0 }, sceneOf(1000, 1000), VIEW) === c;
})(), 'so React is not re-rendered for a no-op');

console.log('');
console.log('panning, and not losing the scene');

check('panning right moves the view right', (() => {
  const c = pan({ x: 500, y: 300, zoom: 1 }, -100, 0, sceneOf(2000, 600), VIEW);
  return c.x > 500;
})(), 'dragging the canvas left looks right');

check('a pan at zoom 2 covers half the scene distance', (() => {
  const scene = sceneOf(4000, 4000);
  const one = pan({ x: 2000, y: 2000, zoom: 1 }, -100, 0, scene, VIEW);
  const two = pan({ x: 2000, y: 2000, zoom: 2 }, -100, 0, scene, VIEW);
  return near(one.x - 2000, 100) && near(two.x - 2000, 50);
})());

check('the scene cannot be panned away entirely', (() => {
  // Run off in every direction as hard as the clamp allows, at several zooms,
  // and there must still be scene in front of the camera every time.
  const scene = sceneOf(2000, 1000);
  const corners: readonly (readonly [number, number])[] =
    [[-500, -500], [500, 500], [-500, 500], [500, -500]];
  for (const zoom of [MIN_ZOOM, 0.5, 1, 3, MAX_ZOOM]) {
    for (const [dx, dy] of corners) {
      let c = { ...fit(scene, VIEW), zoom };
      for (let i = 0; i < 200; i += 1) c = pan(c, dx, dy, scene, VIEW);
      if (overlap(c, scene, VIEW) <= 0) return false;
    }
  }
  return true;
})(), '20 runaway drags at five zoom levels, scene still in view every time');

check('the clamp leaves room to reach every corner', (() => {
  // The weaker rule still has to be strong enough: at a readable zoom, each
  // corner of the scene can be brought into view.
  const scene = sceneOf(7476, 900);
  return ([[0, 0], [7476, 0], [0, 900], [7476, 900]] as const).every(([x, y]) => {
    const c = centreOn({ x: 0, y: 0, zoom: 1 }, x, y, scene, VIEW);
    return contains(c, x, y, VIEW);
  });
})(), 'on the widest scene the layout engine is known to produce');

check('centring puts a node in the middle', (() => {
  const scene = sceneOf(4000, 2000);
  const c = centreOn({ x: 100, y: 100, zoom: 2 }, 3000, 1500, scene, VIEW);
  return near(c.x, 3000) && near(c.y, 1500) && c.zoom === 2;
})(), 'how a keyboard walk follows an off-screen node');

check('clamping an already-legal camera leaves it alone', (() => {
  const scene = sceneOf(2000, 1000);
  const c = { x: 1000, y: 500, zoom: 1.5 };
  const after = clampCamera(c, scene, VIEW);
  return near(after.x, c.x) && near(after.y, c.y) && near(after.zoom, c.zoom);
})());

console.log('');
console.log('what is in view');

check('contains agrees with the viewBox', (() => {
  const viewport = { width: 400, height: 200 };
  const c = { x: 1000, y: 500, zoom: 1 };
  const [x, y, w, h] = viewBox(c, viewport).split(' ').map(Number) as [number, number, number, number];
  const inside = (px: number, py: number): boolean => px >= x && px <= x + w && py >= y && py <= y + h;
  const points: readonly (readonly [number, number])[] =
    [[1000, 500], [801, 401], [1199, 599], [700, 500], [1000, 300]];
  return points.every(([px, py]) => inside(px, py) === contains(c, px, py, viewport));
})());

console.log(`\n${failures === 0 ? 'all checks passed' : `${failures} FAILED`}\n`);
process.exitCode = failures === 0 ? 0 : 1;
