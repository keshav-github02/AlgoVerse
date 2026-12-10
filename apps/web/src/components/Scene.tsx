/**
 * Maps the renderer's element tree to React, and drives the camera.
 *
 * The renderer hands over data, so nothing here trusts raw markup and no
 * drawing logic is duplicated between the app and the generated demo page.
 * The camera arithmetic is the renderer's too - this file only turns pointer
 * and key events into calls on it.
 */

import {
  Fragment, useCallback, useEffect, useRef, useState,
  type JSX, type KeyboardEvent, type MouseEvent, type PointerEvent,
  type SVGProps, type WheelEvent,
} from 'react';
import type { NodeId, PositionedNode, PositionedScene } from '@algoverse/core';
import {
  ZOOM_STEP, centreOn, contains, fit, pan, sceneElements, viewBox, zoomBy,
  type Camera, type Emphasis, type SceneElement, type Viewport,
} from '@algoverse/renderer';

interface Props {
  /** Every node that ever exists, not only the ones in this step. */
  readonly scene: PositionedScene;
  /** The ones not in this step, drawn faded rather than removed. */
  readonly off?: readonly NodeId[];
  readonly visited: readonly NodeId[];
  readonly selected: NodeId | null;
  readonly showLabels: boolean;
  readonly emphasis?: ReadonlyMap<NodeId, Emphasis>;
  readonly onSelect: (id: NodeId | null) => void;
}

/**
 * What React should call an element, so that the same thing keeps the same
 * element between steps.
 *
 * Keying by position in the list is the default and it is wrong here: the list
 * is rebuilt on every step, so element seven can be a different node from one
 * frame to the next. React then reuses the DOM node for something else, and a
 * CSS transition either does not run or runs on the wrong thing. The renderer
 * already stamps `data-node` and `data-edge` for exactly this - the generated
 * demo page finds its elements by them - so identity is available and only
 * needs using.
 */
function identityOf(el: SceneElement, fallback: string): string {
  const node = el.attrs['data-node'];
  if (node !== undefined) return `n${String(node)}`;
  const edge = el.attrs['data-edge'];
  if (edge !== undefined) return `e${String(edge)}:${el.tag}`;
  return fallback;
}

/** Attribute bags are validated by the renderer, not by JSX's prop types. */
const asProps = <T,>(attrs: SceneElement['attrs']): SVGProps<T> =>
  attrs as unknown as SVGProps<T>;

interface NodeHandlers {
  readonly selected: NodeId | null;
  /** The one node that is in the tab order. See `focused` below. */
  readonly focus: NodeId | null;
  readonly onSelect: (id: NodeId | null) => void;
  readonly onKey: (e: KeyboardEvent<SVGGElement>, id: NodeId) => void;
  /** Whether the pointer moved since it went down, so a pan is not a click. */
  readonly dragged: () => boolean;
}

function toReact(el: SceneElement, key: string, h: NodeHandlers): JSX.Element {
  if (el.tag === 'g') {
    const raw = el.attrs['data-node'];
    const id = typeof raw === 'number' ? (raw as NodeId) : null;
    const base = asProps<SVGGElement>(el.attrs);
    const classes = String(el.attrs['className'] ?? '');
    const className = id !== null && id === h.selected ? `${classes} av-selected` : classes;
    // A node that is not part of this step is hidden by the stylesheet, so it
    // should not be read out, focused, or clicked either.
    const gone = classes.includes('av-off');
    return (
      <g
        {...base}
        className={className}
        key={key}
        {...(gone ? { 'aria-hidden': true } : {})}
        {...(id === null || gone ? {} : {
          style: { cursor: 'pointer' },
          /*
           * A roving tabindex: exactly one node is in the tab order, and the
           * arrow keys move which one. Giving every node `tabIndex={0}` would
           * put a six-hundred-node graph between the canvas and the console,
           * which is worse for a keyboard user than no focus at all.
           */
          tabIndex: id === h.focus ? 0 : -1,
          // Not `aria-selected`, which a `listitem` may not carry.
          ...(id === h.selected ? { 'aria-current': true } : {}),
          onClick: (e: MouseEvent<SVGGElement>) => {
            e.stopPropagation();
            // A drag that happened to start on a node is a pan, not a click.
            if (h.dragged()) return;
            h.onSelect(id === h.selected ? null : id);
          },
          onKeyDown: (e: KeyboardEvent<SVGGElement>) => h.onKey(e, id),
        })}
      >
        {el.children.map((c, i) => toReact(c, `${key}.${identityOf(c, String(i))}`, h))}
      </g>
    );
  }
  if (el.tag === 'text') {
    return <text {...asProps<SVGTextElement>(el.attrs)} key={key}>{el.text}</text>;
  }
  if (el.tag === 'rect') {
    return <rect {...asProps<SVGRectElement>(el.attrs)} key={key} />;
  }
  return <path {...asProps<SVGPathElement>(el.attrs)} key={key} />;
}

/**
 * Reading order for the keyboard: left to right, then top to bottom.
 *
 * Not document order, which is whatever order the plugin allocated nodes in,
 * and not edge order, which would strand anything unreachable. Layout has
 * already decided where things are; following that is the order a sighted user
 * sees, which is the point.
 */
function readingOrder(scene: PositionedScene, off: ReadonlySet<NodeId>): readonly PositionedNode[] {
  return scene.nodes
    .filter((n) => !off.has(n.node.id))
    .slice()
    .sort((a, b) => (Math.abs(a.y - b.y) > a.height / 2 ? a.y - b.y : a.x - b.x));
}

const BTN = 'rounded border border-[var(--line)] bg-[var(--panel)] px-1.5 py-0.5 font-mono ' +
  'text-[10px] leading-4 text-[var(--dim)] hover:border-[var(--faint)] ' +
  'focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--accent)]';

export function Scene({
  scene, off, visited, selected, showLabels, emphasis, onSelect,
}: Props): JSX.Element {
  const hostRef = useRef<HTMLDivElement>(null);
  const svgRef = useRef<SVGSVGElement>(null);
  const [viewport, setViewport] = useState<Viewport>({ width: 0, height: 0 });
  const [camera, setCamera] = useState<Camera | null>(null);
  const drag = useRef<{ id: number; x: number; y: number } | null>(null);
  /** Set once a drag actually moves, and read by the click that follows it. */
  const dragged = useRef(false);
  const offSet = new Set(off ?? []);
  const order = readingOrder(scene, offSet);
  const [focused, setFocused] = useState<NodeId | null>(null);

  // The viewport is whatever the panel gives us, which changes with the window
  // and with the panels around it, so it is measured rather than assumed.
  useEffect(() => {
    const host = hostRef.current;
    if (host === null) return;
    const observer = new ResizeObserver(([entry]) => {
      if (entry === undefined) return;
      const { width, height } = entry.contentRect;
      setViewport((v) => (v.width === width && v.height === height ? v : { width, height }));
    });
    observer.observe(host);
    return () => observer.disconnect();
  }, []);

  const reframe = useCallback(() => {
    if (viewport.width > 0) setCamera(fit(scene, viewport));
  }, [scene, viewport]);

  /*
   * Open framed on the whole structure, and reframe when the structure grows
   * past the frame - but never while the user is looking somewhere. A camera
   * that resets itself on every command would make the canvas unusable exactly
   * when there is most to look at.
   */
  const span = `${Math.round(scene.width)}x${Math.round(scene.height)}`;
  const lastSpan = useRef(span);
  useEffect(() => {
    if (camera === null || lastSpan.current !== span) {
      lastSpan.current = span;
      reframe();
    }
  }, [span, camera, reframe]);

  const shown = camera === null ? fit(scene, viewport) : camera;

  const onWheel = (e: WheelEvent<SVGSVGElement>): void => {
    const host = hostRef.current;
    if (host === null) return;
    e.preventDefault();
    const box = host.getBoundingClientRect();
    // A trackpad reports small deltas and a mouse large ones, so the gesture is
    // scaled rather than counted in notches.
    const factor = Math.exp(-e.deltaY / 420);
    setCamera(zoomBy(shown, factor, { x: e.clientX - box.left, y: e.clientY - box.top },
      scene, viewport));
  };

  const onPointerDown = (e: PointerEvent<SVGSVGElement>): void => {
    // Only a plain primary drag pans; anything else is a click or a gesture
    // the browser owns.
    if (e.button !== 0 || e.ctrlKey || e.metaKey) return;
    drag.current = { id: e.pointerId, x: e.clientX, y: e.clientY };
    dragged.current = false;
    e.currentTarget.setPointerCapture(e.pointerId);
  };

  const onPointerMove = (e: PointerEvent<SVGSVGElement>): void => {
    const d = drag.current;
    if (d === null || d.id !== e.pointerId) return;
    const dx = e.clientX - d.x;
    const dy = e.clientY - d.y;
    if (dx === 0 && dy === 0) return;
    dragged.current = true;
    drag.current = { id: d.id, x: e.clientX, y: e.clientY };
    setCamera(pan(shown, dx, dy, scene, viewport));
  };

  const endDrag = (e: PointerEvent<SVGSVGElement>): void => {
    const d = drag.current;
    if (d === null || d.id !== e.pointerId) return;
    drag.current = null;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
  };

  const zoomAtCentre = (factor: number): void =>
    setCamera(zoomBy(shown, factor, { x: viewport.width / 2, y: viewport.height / 2 },
      scene, viewport));

  /** Bring a node into view if it is not already, then focus it. */
  const goTo = useCallback((node: PositionedNode | undefined): void => {
    if (node === undefined) return;
    setFocused(node.node.id);
    if (!contains(shown, node.x, node.y, viewport, node.width)) {
      setCamera(centreOn(shown, node.x, node.y, scene, viewport));
    }
    const el = svgRef.current?.querySelector<SVGGElement>(`g[data-node="${node.node.id}"]`);
    el?.focus();
  }, [shown, viewport, scene]);

  const onNodeKey = (e: KeyboardEvent<SVGGElement>, id: NodeId): void => {
    const at = order.findIndex((n) => n.node.id === id);
    const step = (delta: number): void => {
      e.preventDefault();
      e.stopPropagation();
      goTo(order[Math.max(0, Math.min(order.length - 1, at + delta))]);
    };
    switch (e.key) {
      case 'Enter':
      case ' ':
        e.preventDefault();
        e.stopPropagation();
        onSelect(id === selected ? null : id);
        return;
      case 'Escape':
        e.stopPropagation();
        onSelect(null);
        return;
      case 'ArrowRight': step(1); return;
      case 'ArrowLeft': step(-1); return;
      // Down and up move a screenful, which on a tree is roughly a level and on
      // a long linear structure is a page.
      case 'ArrowDown': step(Math.max(1, Math.round(order.length / 10))); return;
      case 'ArrowUp': step(-Math.max(1, Math.round(order.length / 10))); return;
      case 'Home': e.preventDefault(); e.stopPropagation(); goTo(order[0]); return;
      case 'End': e.preventDefault(); e.stopPropagation(); goTo(order[order.length - 1]); return;
      default:
    }
  };

  // The selection can be made from elsewhere - a quiz answer, a restored
  // session - and the tab stop should follow it.
  useEffect(() => {
    if (selected !== null) setFocused(selected);
  }, [selected]);

  if (scene.nodes.length === 0) {
    return (
      <div className="flex h-full items-center justify-center text-xs italic text-[var(--faint)]">
        Nothing built yet - run a command below.
      </div>
    );
  }

  const tabStop = focused !== null && order.some((n) => n.node.id === focused)
    ? focused
    : order[0]?.node.id ?? null;

  return (
    <div ref={hostRef} className="relative h-full w-full overflow-hidden">
      <svg
        ref={svgRef}
        viewBox={viewBox(shown, viewport)}
        role="list"
        aria-label="structure"
        className="h-full w-full cursor-grab touch-none active:cursor-grabbing"
        onClick={() => { if (!dragged.current) onSelect(null); }}
        onWheel={onWheel}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={endDrag}
        onPointerCancel={endDrag}
      >
        {sceneElements(scene, {
          highlight: visited,
          showLabels,
          ...(off === undefined ? {} : { off }),
          ...(emphasis === undefined ? {} : { emphasis }),
        }).map((el, i) => {
          // The four top-level groups - edges, arrows, weights, nodes - are
          // always in this order, so their index is a stable identity.
          const key = String(el.attrs['className'] ?? i);
          return (
            <Fragment key={key}>
              {toReact(el, key, {
                selected, focus: tabStop, onSelect, onKey: onNodeKey,
                dragged: () => dragged.current,
              })}
            </Fragment>
          );
        })}
      </svg>
      <div className="pointer-events-none absolute bottom-1.5 right-1.5 flex items-center gap-1">
        <span className="rounded bg-[var(--panel)]/85 px-1 font-mono text-[10px] text-[var(--faint)]">
          {Math.round(shown.zoom * 100)}%
        </span>
        <button
          className={`${BTN} pointer-events-auto`} onClick={() => zoomAtCentre(1 / ZOOM_STEP)}
          aria-label="Zoom out"
        >&minus;</button>
        <button
          className={`${BTN} pointer-events-auto`} onClick={() => zoomAtCentre(ZOOM_STEP)}
          aria-label="Zoom in"
        >+</button>
        <button className={`${BTN} pointer-events-auto`} onClick={reframe}>fit</button>
      </div>
    </div>
  );
}
