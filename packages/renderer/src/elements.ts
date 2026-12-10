/**
 * The drawing, as data.
 *
 * Building an element tree rather than a string means the same drawing code
 * serves a React tree and a file on disk. Without it the two would drift, or
 * React would have to trust raw markup.
 *
 * Attribute names are written the way React wants them (`className`,
 * `textAnchor`); the serialiser converts to SVG spelling.
 */

import type { NodeId, PositionedScene } from '@algoverse/core';

export type AttrValue = string | number;
export interface Attrs { readonly [key: string]: AttrValue }

export type SceneElement =
  | { readonly tag: 'path' | 'rect'; readonly attrs: Attrs }
  | { readonly tag: 'text'; readonly attrs: Attrs; readonly text: string }
  | { readonly tag: 'g'; readonly attrs: Attrs; readonly children: readonly SceneElement[] };

/**
 * Relative weight of a node in the current view. The caller decides what the
 * levels mean - the renderer only knows one reads louder than the next.
 */
export type Emphasis = 'primary' | 'secondary' | 'muted';

export interface RenderOptions {
  /** Nodes drawn with an emphasis ring and a corner tick. */
  readonly highlight?: readonly NodeId[];
  /** Nodes pushed into the background. */
  readonly dim?: readonly NodeId[];
  /**
   * Nodes not present at this moment, drawn faded out where they will stand.
   * Distinct from `dim`: dim is still part of the picture, off is not there
   * yet or no longer there. Given so that markup drawn over a whole timeline
   * can open on one step of it without a flash of everything at once.
   */
  readonly off?: readonly NodeId[];
  /** Per-node weighting. Absent nodes are drawn normally. */
  readonly emphasis?: ReadonlyMap<NodeId, Emphasis>;
  /** Show the small label under each value. */
  readonly showLabels?: boolean;
  /** Accessible description of the whole picture. */
  readonly title?: string;
}

const WEIGHT: Record<Emphasis, number> = { primary: 2, secondary: 1, muted: 0 };

/** An edge is only as loud as its quieter end. */
function edgeEmphasis(a: Emphasis | undefined, b: Emphasis | undefined): Emphasis | undefined {
  if (a === undefined || b === undefined) return undefined;
  return WEIGHT[a] <= WEIGHT[b] ? a : b;
}

const PALETTE_SIZE = 6;

/** Trims float noise so output is stable and diffable. */
const n2 = (v: number): number => Math.round(v * 100) / 100;

export function sceneElements(
  scene: PositionedScene,
  options: RenderOptions = {},
): readonly SceneElement[] {
  const highlight = new Set(options.highlight ?? []);
  const dim = new Set(options.dim ?? []);
  const off = new Set(options.off ?? []);
  const showLabels = options.showLabels ?? true;
  const hue = (origin: number): string => `var(--av-c${origin % PALETTE_SIZE})`;

  /*
   * Which palette slot a node takes. A plugin that declares a group is saying
   * the partition is the thing worth seeing; one that does not is showing
   * where its nodes came from. Nothing needs both, so one channel serves both.
   */
  const originOf = new Map<NodeId, number>();
  for (const p of scene.nodes) originOf.set(p.node.id, p.node.group ?? p.node.origin);

  /*
   * Colour must not be the only thing saying which generation - or which
   * partition - a node belongs to. So each node also carries that number as a
   * row of pips along its left edge, which is readable with any colour vision
   * and in a black-and-white print of the page.
   *
   * They appear only when the scene actually has more than one, which is
   * exactly when hue is carrying meaning. A structure with no history would
   * otherwise get a pip on every node saying nothing.
   */
  const slots = new Set(originOf.values());
  const marked = slots.size > 1;
  /** Whether the scene distinguishes partitions rather than generations. */
  const byGroup = scene.nodes.some((p) => p.node.group !== undefined);

  const emphasis = options.emphasis;
  const weights: SceneElement[] = [];
  const arrows: SceneElement[] = [];
  const edges: SceneElement[] = scene.edges.map((e) => {
    const dy = e.y2 - e.y1;
    // A link is a straight line; hierarchy curves, because it always descends.
    const d = e.kind === 'link' || Math.abs(dy) < 1
      ? `M${n2(e.x1)},${n2(e.y1)} L${n2(e.x2)},${n2(e.y2)}`
      : `M${n2(e.x1)},${n2(e.y1)} C${n2(e.x1)},${n2(e.y1 + dy * 0.45)} ` +
        `${n2(e.x2)},${n2(e.y2 - dy * 0.45)} ${n2(e.x2)},${n2(e.y2)}`;
    const em = emphasis === undefined
      ? undefined
      : edgeEmphasis(emphasis.get(e.from), emphasis.get(e.to));
    return {
      tag: 'path',
      attrs: {
        className: [
          'av-edge',
          e.reused ? 'av-reused' : '',
          e.kind === 'link' ? 'av-link' : '',
          em === undefined ? '' : `av-em-${em}`,
          off.has(e.from) || off.has(e.to) ? 'av-off' : '',
        ].filter((c) => c !== '').join(' '),
        'data-edge': `${e.from}:${e.slot}:${e.to}`,
        // Colour by the child's origin: a pointer into older memory reads older.
        stroke: hue(originOf.get(e.to) ?? 0),
        d,
      },
    };
  });

  /**
   * An arrowhead at the target end, for pointers whose direction position
   * cannot show. A tree edge needs none: the parent is the one higher up.
   */
  for (const e of scene.edges) {
    if (e.directed !== true) continue;
    // The curve leaves vertically, so take the tangent the path actually has.
    const tx = e.kind === 'link' || Math.abs(e.y2 - e.y1) < 1 ? e.x2 - e.x1 : 0;
    const ty = e.kind === 'link' || Math.abs(e.y2 - e.y1) < 1 ? e.y2 - e.y1 : e.y2 - e.y1;
    const len = Math.hypot(tx, ty);
    if (len < 1e-6) continue;
    const ux = tx / len;
    const uy = ty / len;
    const size = 7;
    // Base of the head, and its two corners across the direction of travel.
    const bx = e.x2 - ux * size;
    const by = e.y2 - uy * size;
    const wing = size * 0.5;
    arrows.push({
      tag: 'path',
      attrs: {
        className: off.has(e.from) || off.has(e.to) ? 'av-arrow av-off' : 'av-arrow',
        'data-edge': `${e.from}:${e.slot}:${e.to}`,
        fill: hue(originOf.get(e.to) ?? 0),
        d: `M${n2(e.x2)},${n2(e.y2)} L${n2(bx - uy * wing)},${n2(by + ux * wing)} ` +
           `L${n2(bx + uy * wing)},${n2(by - ux * wing)} Z`,
      },
    });
  }

  // Weights ride above the edges so a line never crosses its own number.
  for (const e of scene.edges) {
    if (e.weight === undefined) continue;
    weights.push({
      tag: 'text',
      attrs: {
        className: off.has(e.from) || off.has(e.to) ? 'av-weight av-off' : 'av-weight',
        'data-edge': `${e.from}:${e.slot}:${e.to}`,
        x: n2((e.x1 + e.x2) / 2),
        y: n2((e.y1 + e.y2) / 2),
        textAnchor: 'middle',
        dy: '0.32em',
      },
      text: String(e.weight),
    });
  }

  const nodes: SceneElement[] = scene.nodes.map((p) => {
    const { node } = p;
    const x = p.x - p.width / 2;
    const y = p.y - p.height / 2;
    const colour = hue(node.group ?? node.origin);
    const classes = ['av-node'];
    if (highlight.has(node.id)) classes.push('av-highlight');
    if (dim.has(node.id)) classes.push('av-dim');
    if (off.has(node.id)) classes.push('av-off');
    const em = emphasis?.get(node.id);
    if (em !== undefined) classes.push(`av-em-${em}`);

    const children: SceneElement[] = [
      {
        tag: 'rect',
        attrs: {
          x: n2(x), y: n2(y), width: n2(p.width), height: n2(p.height),
          rx: 5, stroke: colour,
        },
      },
      {
        tag: 'text',
        attrs: { className: 'av-value', x: n2(p.x), y: n2(y + p.height * 0.48), textAnchor: 'middle' },
        // A node may hold several keys; layout has already made room for them.
        text: node.values === undefined ? String(node.value) : node.values.join(' '),
      },
    ];
    if (showLabels) {
      children.push({
        tag: 'text',
        attrs: { className: 'av-label', x: n2(p.x), y: n2(y + p.height * 0.78), textAnchor: 'middle' },
        text: node.label,
      });
    }
    {
      children.push({
        tag: 'path',
        attrs: {
          className: 'av-tick',
          fill: colour,
          d: `M${n2(x + p.width - 11)},${n2(y)} L${n2(x + p.width)},${n2(y)} ` +
             `L${n2(x + p.width)},${n2(y + 11)} Z`,
        },
      });
    }

    const slot = originOf.get(node.id) ?? 0;
    if (marked) {
      // One pip per slot, counted from one, stacked down the left inside edge.
      // A count is the one encoding that needs neither colour nor a legend.
      const count = (slot % PALETTE_SIZE) + 1;
      const pitch = 4.2;
      const top = p.y - ((count - 1) * pitch) / 2;
      for (let i = 0; i < count; i += 1) {
        children.push({
          tag: 'rect',
          attrs: {
            className: 'av-pip',
            fill: colour,
            x: n2(x + 3), y: n2(top + i * pitch - 1.1),
            width: 2.2, height: 2.2, rx: 1.1,
          },
        });
      }
    }

    return {
      tag: 'g',
      attrs: {
        className: classes.join(' '),
        'data-node': node.id,
        role: 'listitem',
        'aria-label': `${node.role} ${node.label}, ` +
          `${node.values === undefined ? `value ${node.value}` : `keys ${node.values.join(', ')}`}` +
          // Whichever of the two the colour means, say it in words as well.
          (marked ? `, ${byGroup ? `group ${slot}` : `from generation ${slot}`}` : '') +
          (highlight.has(node.id) ? ', visited' : ''),
      },
      children,
    };
  });

  /*
   * `role="presentation"` on the four wrappers, so the nodes' `listitem` roles
   * belong to the `list` on the <svg> itself. Without it the list has no
   * items - a grouping element between the two breaks the pair, and a screen
   * reader announces an empty list over a canvas full of structure.
   */
  return [
    { tag: 'g', attrs: { className: 'av-edges', role: 'presentation' }, children: edges },
    { tag: 'g', attrs: { className: 'av-arrows', role: 'presentation' }, children: arrows },
    { tag: 'g', attrs: { className: 'av-weights', role: 'presentation' }, children: weights },
    { tag: 'g', attrs: { className: 'av-nodes', role: 'presentation' }, children: nodes },
  ];
}
