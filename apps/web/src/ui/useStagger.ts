import { useEffect, useState, type CSSProperties } from 'react';
import { prefersReducedMotion } from './usePresence';

const reduced = (): boolean => typeof window === 'undefined' || prefersReducedMotion();

/** Rows past this index appear together with it (see `[data-stg]` in ui.css). */
export const STAGGER_ITEMS = 8;
/** How long after a list appears its rows still count as "first appearance". */
const WINDOW_MS = 450;

/**
 * True for a short window after a list first appears: on mount, when `ready` turns true (the
 * first rows of a new result set) or when `resetKey` changes. Rows rendered inside the window
 * carry `[data-stg]` and play a one-shot entrance; the attribute is dropped afterwards, which
 * does not replay anything, and elements mounted later (virtualization scroll, re-sort,
 * filtering) never get it. Always false under reduced motion.
 */
export function useStagger(ready = true, resetKey: unknown = null): boolean {
  const [open, setOpen] = useState(() => ready && !reduced());
  const [prev, setPrev] = useState({ ready, resetKey });
  if (prev.ready !== ready || prev.resetKey !== resetKey) {
    setPrev({ ready, resetKey });
    if (ready && !reduced() && (!prev.ready || prev.resetKey !== resetKey)) {
      setOpen(true);
    }
  }
  useEffect(() => {
    if (!open) return;
    const timer = setTimeout(() => setOpen(false), WINDOW_MS);
    return () => clearTimeout(timer);
  }, [open, prev]);
  return open;
}

/** Row index to stagger by, or undefined once the list's first-appearance window is over. */
export const staggerIndex = (on: boolean, index: number): number | undefined =>
  on ? Math.min(Math.max(index, 0), STAGGER_ITEMS - 1) : undefined;

/** Attributes for a staggered row: spread, or merge `style` yourself when the row has its own. */
export function staggerAttrs(i: number | undefined): {
  'data-stg'?: '';
  style?: CSSProperties;
} {
  return i === undefined ? {} : { 'data-stg': '', style: { '--i': i } as CSSProperties };
}
