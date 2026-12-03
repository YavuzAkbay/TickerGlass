import { useCallback, useLayoutEffect, useRef, useState, type PointerEvent } from 'react';

/** Gap kept between the card and the window edges. */
const MARGIN = 8;
/** Default spot, from the chart's top left: clear of the drawing dock and the chart island. */
const DEFAULT_OFFSET = { x: 64, y: 60 };

interface Point {
  x: number;
  y: number;
}

/** Where the user last dropped the card (this session). */
let remembered: Point | null = null;

function clampToWindow(p: Point, el: HTMLElement): Point {
  const maxX = window.innerWidth - el.offsetWidth - MARGIN;
  const maxY = window.innerHeight - el.offsetHeight - MARGIN;
  return {
    x: Math.round(Math.max(MARGIN, Math.min(maxX, p.x))),
    y: Math.round(Math.max(MARGIN, Math.min(maxY, p.y))),
  };
}

function defaultSpot(): Point {
  const chart = document.querySelector('.center')?.getBoundingClientRect();
  return { x: (chart?.left ?? 0) + DEFAULT_OFFSET.x, y: (chart?.top ?? 0) + DEFAULT_OFFSET.y };
}

/**
 * Position of a card floating over the chart: starts at the chart's top left,
 * drags by its header, stays inside the window and reopens where it was left.
 */
export function useFloatingPanel(enabled: boolean) {
  const [el, setEl] = useState<HTMLElement | null>(null);
  const [pos, setPos] = useState<Point | null>(null);
  const drag = useRef<{ dx: number; dy: number } | null>(null);

  useLayoutEffect(() => {
    if (!enabled || !el) return;
    const place = () => {
      const next = clampToWindow(remembered ?? defaultSpot(), el);
      setPos((p) => (p && p.x === next.x && p.y === next.y ? p : next));
    };
    place();
    // A taller tab must not push the footer off screen.
    const ro = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(place);
    ro?.observe(el);
    window.addEventListener('resize', place);
    return () => {
      ro?.disconnect();
      window.removeEventListener('resize', place);
    };
  }, [enabled, el]);

  const onPointerDown = useCallback(
    (e: PointerEvent<HTMLElement>) => {
      if (!el || e.button !== 0 || (e.target as HTMLElement).closest('button')) return;
      const box = el.getBoundingClientRect();
      drag.current = { dx: e.clientX - box.left, dy: e.clientY - box.top };
      e.currentTarget.setPointerCapture(e.pointerId);
      e.preventDefault();
    },
    [el],
  );
  const onPointerMove = useCallback(
    (e: PointerEvent<HTMLElement>) => {
      if (!el || !drag.current) return;
      remembered = clampToWindow(
        { x: e.clientX - drag.current.dx, y: e.clientY - drag.current.dy },
        el,
      );
      setPos(remembered);
    },
    [el],
  );
  const onPointerUp = useCallback(() => {
    drag.current = null;
  }, []);

  return {
    attach: setEl,
    style: pos ? { left: pos.x, top: pos.y } : undefined,
    handle: enabled
      ? { onPointerDown, onPointerMove, onPointerUp, onPointerCancel: onPointerUp }
      : {},
  };
}
