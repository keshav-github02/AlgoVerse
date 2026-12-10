/**
 * The camera.
 *
 * A viewport over a scene, and nothing else. It holds a centre and a zoom, it
 * converts between the two coordinate systems, and it clamps itself so the
 * scene can never be lost off-screen. It has never heard of a segment tree, a
 * version, or React.
 *
 * It exists because layout is honest about size. A persistent structure of
 * sixty-four elements across thirty-two versions lays out about 7 500 pixels
 * wide, and a viewBox pinned to the whole scene squeezes that into whatever
 * the container happens to be - nodes a few pixels across, with no way in.
 * Panning and zooming is the only answer, and it belongs here rather than in
 * the app, because the generated demo page needs exactly the same behaviour
 * and two implementations would drift.
 *
 * Pure data in, pure data out: every operation returns a new camera, so a
 * camera can be held in React state without a mutable reference, compared for
 * equality, and serialised.
 */

import type { PositionedScene } from '@algoverse/core';

export interface Camera {
  /** Centre of the view, in scene coordinates. */
  readonly x: number;
  readonly y: number;
  /** Scene units per viewport unit. Above 1 is closer in. */
  readonly zoom: number;
}

export interface Viewport {
  readonly width: number;
  readonly height: number;
}

/**
 * How far in and out the camera will go.
 *
 * The floor is set by the largest scene the layout engine is known to produce
 * - 64 elements across 32 versions comes out about 7 500px wide - which has to
 * fit a panel of roughly 900px. Anything higher and `fit` could not do its job
 * on the very case that made a camera necessary.
 */
export const MIN_ZOOM = 0.05;
export const MAX_ZOOM = 8;

/** One notch of the zoom buttons or the keyboard. A wheel gesture is finer. */
export const ZOOM_STEP = 1.25;

const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));

/**
 * The whole scene, centred.
 *
 * Zoom is deliberately capped at 1 rather than filling the viewport: a stack
 * of three nodes blown up to fill a widescreen panel reads as a mistake, and
 * every structure starting at the same scale is what makes two of them
 * comparable at a glance.
 */
export function fit(scene: PositionedScene, viewport: Viewport): Camera {
  const width = Math.max(1, scene.width);
  const height = Math.max(1, scene.height);
  if (viewport.width <= 0 || viewport.height <= 0) {
    return { x: width / 2, y: height / 2, zoom: 1 };
  }
  const zoom = clamp(Math.min(viewport.width / width, viewport.height / height), MIN_ZOOM, 1);
  return { x: width / 2, y: height / 2, zoom };
}

/** What the SVG viewBox should be for this camera. */
export function viewBox(camera: Camera, viewport: Viewport): string {
  const w = Math.max(1, viewport.width) / camera.zoom;
  const h = Math.max(1, viewport.height) / camera.zoom;
  const r = (v: number): number => Math.round(v * 100) / 100;
  return `${r(camera.x - w / 2)} ${r(camera.y - h / 2)} ${r(w)} ${r(h)}`;
}

/**
 * Keep the scene reachable.
 *
 * Not "keep the scene fully on screen": at high zoom that is impossible, and at
 * low zoom it would forbid the perfectly reasonable act of looking at a corner.
 * The rule is weaker and more useful - **the view must always overlap the
 * scene**, by at least a quarter of whichever of the two is smaller. Pan as far
 * as you like and there is still something in front of you and a way back.
 *
 * Written as an interval on the centre: the view spans `x +/- w/2` and the
 * scene spans `0..width`, so demanding an overlap of `ov` is exactly
 * `x` in `[-w/2 + ov, width + w/2 - ov]`. That interval is never empty,
 * because `ov` is at most an eighth of `w + width`.
 */
export function clampCamera(camera: Camera, scene: PositionedScene, viewport: Viewport): Camera {
  const zoom = clamp(camera.zoom, MIN_ZOOM, MAX_ZOOM);
  const w = Math.max(1, viewport.width) / zoom;
  const h = Math.max(1, viewport.height) / zoom;
  const width = Math.max(1, scene.width);
  const height = Math.max(1, scene.height);
  const keepX = Math.min(w, width) / 4;
  const keepY = Math.min(h, height) / 4;
  return {
    x: clamp(camera.x, -w / 2 + keepX, width + w / 2 - keepX),
    y: clamp(camera.y, -h / 2 + keepY, height + h / 2 - keepY),
    zoom,
  };
}

/** How much of the scene the view covers, as a fraction of the view's area. */
export function overlap(camera: Camera, scene: PositionedScene, viewport: Viewport): number {
  const w = Math.max(1, viewport.width) / camera.zoom;
  const h = Math.max(1, viewport.height) / camera.zoom;
  const across = Math.max(0, Math.min(camera.x + w / 2, Math.max(1, scene.width)) - Math.max(camera.x - w / 2, 0));
  const down = Math.max(0, Math.min(camera.y + h / 2, Math.max(1, scene.height)) - Math.max(camera.y - h / 2, 0));
  return (across * down) / (w * h);
}

/** Slide the view by a distance given in viewport pixels. */
export function pan(
  camera: Camera, dxPixels: number, dyPixels: number,
  scene: PositionedScene, viewport: Viewport,
): Camera {
  return clampCamera(
    { ...camera, x: camera.x - dxPixels / camera.zoom, y: camera.y - dyPixels / camera.zoom },
    scene, viewport,
  );
}

/**
 * Zoom by a factor, holding one viewport point still.
 *
 * Anchoring is what makes wheel zoom feel like a camera rather than a slider:
 * the thing under the pointer is the thing you are moving towards. Pass the
 * viewport centre to zoom without anchoring.
 */
export function zoomBy(
  camera: Camera, factor: number,
  anchor: { readonly x: number; readonly y: number },
  scene: PositionedScene, viewport: Viewport,
): Camera {
  const next = clamp(camera.zoom * factor, MIN_ZOOM, MAX_ZOOM);
  if (next === camera.zoom) return camera;
  // Where the anchor sits relative to the view centre, in scene units, before
  // and after. The difference is how far the centre has to move to hold it.
  const offX = (anchor.x - viewport.width / 2);
  const offY = (anchor.y - viewport.height / 2);
  return clampCamera(
    {
      x: camera.x + offX / camera.zoom - offX / next,
      y: camera.y + offY / camera.zoom - offY / next,
      zoom: next,
    },
    scene, viewport,
  );
}

/**
 * Put a point of the scene in the middle of the view, keeping the zoom.
 *
 * Used when something off-screen becomes the thing worth looking at - a
 * selected node, or the node a keyboard walk has just reached.
 */
export function centreOn(
  camera: Camera, x: number, y: number,
  scene: PositionedScene, viewport: Viewport,
): Camera {
  return clampCamera({ ...camera, x, y }, scene, viewport);
}

/** Whether a point of the scene is inside the view. */
export function contains(
  camera: Camera, x: number, y: number, viewport: Viewport, margin = 0,
): boolean {
  const w = Math.max(1, viewport.width) / camera.zoom / 2;
  const h = Math.max(1, viewport.height) / camera.zoom / 2;
  return Math.abs(x - camera.x) <= w - margin && Math.abs(y - camera.y) <= h - margin;
}
