import { useRef } from 'react';
import { cssLen, evalLen, type SplitterGeometry } from './geometry';
import type { GridNode } from './grid';
import { prefersReducedMotion } from '../ui/usePresence';
import {
  applyAligned,
  dragExcess,
  dragSplitter,
  equalise,
  minExtent,
  rubberBand,
} from './splitter';
import { useLayoutGrid } from './store';

const KEY_STEP_PX = 16;

const nodeAt = (root: GridNode, path: readonly number[]): GridNode | undefined => {
  let n: GridNode | undefined = root;
  for (const i of path) n = n?.kind === 'split' ? n.children[i] : undefined;
  return n;
};

/**
 * Move boundary `g.index` of the split at `g.path` by `dxPx`, starting from
 * `startGrid`, and write the result to the layout store (which autosaves).
 */
function moveBoundary(
  g: SplitterGeometry,
  startGrid: GridNode,
  dxPx: number,
  lenPx: number,
): number {
  const split = nodeAt(startGrid, g.path);
  if (split?.kind !== 'split') return 0;
  const mins = split.children.map((c) => minExtent(c, g.dir));
  const sizes = dragSplitter(split.sizes, g.index, dxPx, lenPx, mins);
  useLayoutGrid.setState({ grid: applyAligned(startGrid, g.path, sizes) });
  return dragExcess(split.sizes, g.index, dxPx, lenPx, mins);
}

/** The 4px divider between two cells (8px hit area): drag to resize, double-click to equalise. */
export function SplitHandle({ geometry: g }: { geometry: SplitterGeometry }) {
  const drag = useRef<{ x: number; y: number; grid: GridNode; len: number } | null>(null);
  const row = g.dir === 'row';

  /** Rubber band: only the divider stretches past the limit; the layout store stays clamped. */
  const stretch = (el: HTMLElement, excessPx: number) => {
    const px = prefersReducedMotion() ? 0 : rubberBand(excessPx);
    el.style.transform = px ? `translate${row ? 'X' : 'Y'}(${px}px)` : '';
  };
  /** Spring back to the limit. */
  const release = (el: HTMLElement) => {
    if (!drag.current) return; // pointerup then lostpointercapture: release once
    drag.current = null;
    if (!el.style.transform) {
      el.style.transition = '';
      return;
    }
    el.style.transition = 'transform var(--dur-2) var(--ease-out)';
    el.style.transform = '';
  };

  const lengthPx = (el: HTMLElement) => {
    const parent = el.parentElement!.getBoundingClientRect();
    return evalLen(g.length, row ? parent.width : parent.height);
  };

  return (
    <div
      className={`grid-splitter ${row ? 'vertical' : 'horizontal'}`}
      role="separator"
      aria-orientation={row ? 'vertical' : 'horizontal'}
      tabIndex={0}
      style={{
        left: cssLen(g.box.x),
        top: cssLen(g.box.y),
        width: cssLen(g.box.w),
        height: cssLen(g.box.h),
      }}
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        const el = e.currentTarget;
        el.setPointerCapture(e.pointerId);
        // A grab mid spring-back drops the rest of the spring (the divider snaps to its limit).
        el.style.transition = 'none';
        drag.current = {
          x: e.clientX,
          y: e.clientY,
          grid: useLayoutGrid.getState().grid,
          len: lengthPx(e.currentTarget),
        };
        e.preventDefault();
      }}
      onPointerMove={(e) => {
        const d = drag.current;
        if (d)
          stretch(
            e.currentTarget,
            moveBoundary(g, d.grid, row ? e.clientX - d.x : e.clientY - d.y, d.len),
          );
      }}
      onPointerUp={(e) => release(e.currentTarget)}
      onPointerCancel={(e) => release(e.currentTarget)}
      onLostPointerCapture={(e) => release(e.currentTarget)}
      onTransitionEnd={(e) => {
        if (e.target === e.currentTarget) e.currentTarget.style.transition = '';
      }}
      onDoubleClick={() => useLayoutGrid.setState((s) => ({ grid: equalise(s.grid, g.path) }))}
      onKeyDown={(e) => {
        const back = e.key === (row ? 'ArrowLeft' : 'ArrowUp');
        const forward = e.key === (row ? 'ArrowRight' : 'ArrowDown');
        if (!back && !forward) return;
        e.preventDefault();
        moveBoundary(
          g,
          useLayoutGrid.getState().grid,
          forward ? KEY_STEP_PX : -KEY_STEP_PX,
          lengthPx(e.currentTarget),
        );
      }}
    />
  );
}
