import { useRef, type PointerEvent } from 'react';
import { releaseSheet, swipeCloses } from './swipe';
import { prefersReducedMotion } from './usePresence';

/** Without this the browser also reads the drag as a fling, and swallows the next tap (for up to
 * a second after a flick) as "stop the fling". React's own touch listeners cannot prevent it. */
const noFling = (e: TouchEvent) => {
  if (e.cancelable) e.preventDefault();
};

/**
 * Handlers for a sheet's handle or header: dragging it down moves the sheet with the finger
 * and closes it past a threshold or on a flick. Only the handle starts the gesture, so
 * scrolling inside the sheet never does. The sheet is the handle's parent.
 */
export function useSwipeDown(onClose: () => void) {
  const drag = useRef<{ id: number; y: number; lastY: number; t: number; v: number } | null>(null);

  const settling = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  const release = (handle: HTMLElement, close: boolean) => {
    const el = handle.parentElement;
    drag.current = null;
    handle.removeEventListener('touchmove', noFling);
    if (el)
      settling.current = releaseSheet(el.style, close ? onClose : null, prefersReducedMotion());
  };

  return {
    onPointerDown: (e: PointerEvent<HTMLElement>) => {
      if (!e.isPrimary || (e.target as Element).closest('button,input,select,a')) return;
      clearTimeout(settling.current);
      drag.current = { id: e.pointerId, y: e.clientY, lastY: e.clientY, t: e.timeStamp, v: 0 };
      e.currentTarget.setPointerCapture(e.pointerId);
      e.currentTarget.addEventListener('touchmove', noFling, { passive: false });
      const sheet = e.currentTarget.parentElement;
      if (sheet) sheet.style.transition = 'none';
    },
    onPointerMove: (e: PointerEvent<HTMLElement>) => {
      const d = drag.current;
      const sheet = e.currentTarget.parentElement;
      if (!d || d.id !== e.pointerId || !sheet) return;
      if (e.timeStamp > d.t) d.v = (e.clientY - d.lastY) / (e.timeStamp - d.t);
      d.lastY = e.clientY;
      d.t = e.timeStamp;
      sheet.style.translate = `0 ${Math.max(0, e.clientY - d.y)}px`;
    },
    onPointerUp: (e: PointerEvent<HTMLElement>) => {
      const d = drag.current;
      if (!d || d.id !== e.pointerId) return;
      // A finger that rested before lifting is not flicking.
      const v = e.timeStamp - d.t > 80 ? 0 : d.v;
      const height = e.currentTarget.parentElement?.offsetHeight ?? 0;
      release(e.currentTarget, swipeCloses(e.clientY - d.y, v, height));
    },
    onPointerCancel: (e: PointerEvent<HTMLElement>) => {
      if (drag.current) release(e.currentTarget, false);
    },
  };
}
