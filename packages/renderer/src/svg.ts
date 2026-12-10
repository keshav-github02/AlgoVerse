/**
 * Renderer: positioned scene in, SVG out.
 *
 * Knows nodes, edges, labels, roles and a camera - see `camera.ts` for the
 * last of those. It has never heard of versions, segment trees or stacks:
 * `origin` is just an integer it maps to a palette slot, and `reused` is just
 * a flag it draws as a dashed stroke.
 */

import type { PositionedScene } from '@algoverse/core';
import { sceneElements, type Attrs, type RenderOptions, type SceneElement } from './elements.ts';
import { viewBox, type Camera, type Viewport } from './camera.ts';

export const SCENE_STYLES = `
.av-edge { fill: none; stroke-linecap: round; stroke-width: 1.5; opacity: .55; }
.av-edge.av-reused { stroke-width: 2.1; stroke-dasharray: 4 3.5; opacity: .95; }
/* A pointer that is not a tree edge: thinner, dotted, and it runs sideways. */
.av-edge.av-link { stroke-width: 1.25; stroke-dasharray: 1.5 3; opacity: .75; }
.av-node rect { stroke-width: 1.25; fill: var(--av-node-bg, #fff); }
.av-node .av-value { font: 600 16px var(--av-mono, ui-monospace, Consolas, monospace);
  font-variant-numeric: tabular-nums; fill: var(--av-text, #171f27); }
.av-node .av-label { font: 9.5px var(--av-mono, ui-monospace, Consolas, monospace);
  fill: var(--av-faint, #8695a3); }
/* Membership, as motion: an element that is not in the current step fades out
   where it stands rather than vanishing. Positions never change - layout is
   computed once over every node that ever exists - so appearing and leaving is
   the whole of what there is to animate. */
.av-node, .av-edge, .av-arrow, .av-weight {
  transition: opacity .15s ease, transform .15s ease;
}
.av-off { opacity: 0; pointer-events: none; }
.av-node.av-off { transform: scale(.86); transform-origin: center; transform-box: fill-box; }
.av-tick { opacity: 0; transition: opacity .15s ease; }
.av-node.av-highlight .av-tick { opacity: 1; }
/* Provenance, repeated as a count so hue is never the only thing saying it.
   Drawn only when the scene has more than one generation or partition. */
.av-pip { stroke: none; opacity: .9; }
/* The focus ring. A node is reachable by keyboard, so it has to be visible
   when it gets there - and visible as a shape, not only as a colour. */
.av-node:focus { outline: none; }
.av-node:focus-visible rect { stroke-width: 3.5; stroke-dasharray: 5 2.5; }
.av-node:focus-visible { outline: none; }
@media (prefers-reduced-motion: reduce) {
  .av-node, .av-edge, .av-arrow, .av-weight, .av-tick { transition: none; }
}
.av-arrows .av-arrow { stroke: none; opacity: .85; }
.av-weights .av-weight { font: 600 10.5px var(--av-mono, ui-monospace, Consolas, monospace);
  fill: var(--av-text, #171f27); paint-order: stroke;
  stroke: var(--av-node-bg, #fff); stroke-width: 3.5px; stroke-linejoin: round; }
.av-node.av-highlight rect { stroke-width: 3; }
.av-node.av-dim { opacity: .12; }
.av-node.av-selected rect { stroke-width: 3.25; }
.av-tick { stroke: none; }
/* Emphasis levels. Weight and dash carry the meaning as well as opacity, so
   the distinction survives for anyone who cannot separate the shades. */
.av-node.av-em-primary rect { stroke-width: 2.75; }
.av-node.av-em-secondary { opacity: .62; }
.av-node.av-em-secondary rect { stroke-dasharray: 3 2.5; }
.av-node.av-em-muted { opacity: .1; }
.av-edge.av-em-primary { opacity: 1; }
.av-edge.av-em-secondary { opacity: .38; }
.av-edge.av-em-muted { opacity: .06; }
`.trim();

export function escapeXml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => {
    switch (c) {
      case '&': return '&amp;';
      case '<': return '&lt;';
      case '>': return '&gt;';
      case '"': return '&quot;';
      default: return '&#39;';
    }
  });
}

/** React spelling to SVG spelling: className becomes class, camelCase becomes kebab. */
function attrName(key: string): string {
  if (key === 'className') return 'class';
  return key.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);
}

function serialize(el: SceneElement): string {
  const attrs = (a: Attrs): string =>
    Object.entries(a)
      .map(([k, v]) => ` ${attrName(k)}="${escapeXml(String(v))}"`)
      .join('');
  if (el.tag === 'g') {
    return `<g${attrs(el.attrs)}>${el.children.map(serialize).join('')}</g>`;
  }
  if (el.tag === 'text') {
    return `<text${attrs(el.attrs)}>${escapeXml(el.text)}</text>`;
  }
  return `<${el.tag}${attrs(el.attrs)} />`;
}

/**
 * The SVG element only. Embed it in a page, or wrap it with `SCENE_STYLES`
 * and a palette to get something standalone.
 *
 * With no camera the whole scene is framed, which is what a page on disk
 * wants. With one, the frame is the camera's - the same function the
 * application calls, so a shared picture and a live one cannot disagree.
 */
export function renderScene(
  scene: PositionedScene,
  options: RenderOptions = {},
  camera?: { readonly camera: Camera; readonly viewport: Viewport },
): string {
  const label = escapeXml(options.title ?? 'structure');
  const title = options.title === undefined ? '' : `<title>${escapeXml(options.title)}</title>`;
  const box = camera === undefined
    ? `0 0 ${Math.round(scene.width * 100) / 100} ${Math.round(scene.height * 100) / 100}`
    : viewBox(camera.camera, camera.viewport);
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${box}"`,
    // The groups below carry the list items, so the list itself is the <svg>
    // only when something is in it; an empty list with no items is invalid.
    ` role="${scene.nodes.length === 0 ? 'img' : 'list'}" aria-label="${label}">`,
    title,
    sceneElements(scene, options).map(serialize).join(''),
    '</svg>',
  ].join('');
}
