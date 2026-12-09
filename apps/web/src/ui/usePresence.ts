import { useLayoutEffect, useState, type RefObject } from 'react';

/** Exit duration in ms (mirrors --dur-exit); the unmount fallback adds a margin. */
export const EXIT_MS = 90;
const FALLBACK_MS = EXIT_MS + 50;

export function prefersReducedMotion(): boolean {
  return typeof window.matchMedia === 'function'
    ? window.matchMedia('(prefers-reduced-motion: reduce)').matches
    : false;
}

/**
 * Enter/exit presence for a panel controlled by `open`. The element stays
 * mounted while it plays its exit transition; style it with `[data-state]`.
 * Reopening mid-exit just flips `state` back (CSS transitions reverse from
 * where they are, nothing restarts).
 *
 * - `mounted`: render the element (true while open or exiting).
 * - `state`: 'open' once the element has been painted in its closed style
 *   (so the enter transition runs), 'closed' while entering/exiting.
 *
 * `ref` must point at the animated element; its `transitionend` unmounts it,
 * with a timer as a fallback (and no exit at all under reduced motion, or when
 * `animateExit` is false: the element unmounts immediately).
 */
export function usePresence(
  open: boolean,
  ref: RefObject<HTMLElement | null>,
  animateExit = true,
): { mounted: boolean; state: 'open' | 'closed' } {
  const [prevOpen, setPrevOpen] = useState(open);
  const [leaving, setLeaving] = useState(false);
  const [entered, setEntered] = useState(false);
  // Derived during render, so the very render that closes still mounts the element.
  if (prevOpen !== open) {
    setPrevOpen(open);
    setLeaving(!open && animateExit && !prefersReducedMotion());
  }
  // `animateExit` turning off mid-exit (a sibling took over) ends it for good.
  if (leaving && !animateExit) setLeaving(false);
  const exiting = leaving && !open && animateExit;

  useLayoutEffect(() => {
    if (open) {
      // Commit the closed style before flipping, or the browser skips the transition.
      void ref.current?.offsetWidth;
      // eslint-disable-next-line react-hooks/set-state-in-effect -- must flip after the forced reflow, in the same layout phase
      setEntered(true);
      return;
    }
    setEntered(false);
    if (!exiting) return;
    const el = ref.current;
    const done = () => setLeaving(false);
    const onEnd = (e: TransitionEvent) => {
      if (e.target === el && e.propertyName === 'opacity') done();
    };
    el?.addEventListener('transitionend', onEnd);
    const timer = setTimeout(done, FALLBACK_MS);
    return () => {
      el?.removeEventListener('transitionend', onEnd);
      clearTimeout(timer);
    };
  }, [open, exiting, ref]);

  return { mounted: open || exiting, state: open && entered ? 'open' : 'closed' };
}

/** 'closed' for the first committed frame, then 'open': drives an enter transition. */
export function useEnterState(ref: RefObject<HTMLElement | null>): 'open' | 'closed' {
  const [state, setState] = useState<'open' | 'closed'>('closed');
  useLayoutEffect(() => {
    void ref.current?.offsetWidth;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- must flip after the forced reflow, in the same layout phase
    setState('open');
  }, [ref]);
  return state;
}

/** Copy live form state and scroll positions, which cloneNode drops. */
function syncClone(src: HTMLElement, copy: HTMLElement): void {
  const from = [src, ...src.querySelectorAll<HTMLElement>('*')];
  const to = [copy, ...copy.querySelectorAll<HTMLElement>('*')];
  from.forEach((a, i) => {
    const b = to[i];
    if (!b) return;
    if (a instanceof HTMLInputElement && b instanceof HTMLInputElement) {
      b.value = a.value;
      b.checked = a.checked;
    } else if (a instanceof HTMLTextAreaElement && b instanceof HTMLTextAreaElement) {
      b.value = a.value;
    } else if (a instanceof HTMLSelectElement && b instanceof HTMLSelectElement) {
      b.selectedIndex = a.selectedIndex;
    }
    if (a.scrollTop) b.dataset['ghostScroll'] = String(a.scrollTop);
  });
  for (const n of copy.querySelectorAll('iframe,video,canvas')) n.remove();
  for (const n of copy.querySelectorAll<HTMLElement>('input,textarea,select,button')) {
    n.removeAttribute('name');
    n.setAttribute('disabled', '');
  }
}

/**
 * Play an exit for an element React is removing: a decorative, inert copy stays
 * in <body> and fades out. Lets components that their parent unmounts (modals,
 * toasts) animate out without an `open` prop. Call from a layout-effect cleanup
 * (element still attached). The copy is only shown if the element is really gone
 * by the next microtask, so a StrictMode effect re-run does not ghost a live one.
 */
export function playExitGhost(el: HTMLElement, pin = false): void {
  if (prefersReducedMotion()) return;
  const rect = el.getBoundingClientRect();
  if (!el.getClientRects().length) return; // not rendered: nothing to animate
  const ghost = el.cloneNode(true) as HTMLElement;
  syncClone(el, ghost);
  ghost.removeAttribute('data-modal-open');
  ghost.removeAttribute('role');
  ghost.removeAttribute('aria-modal');
  ghost.removeAttribute('aria-labelledby');
  ghost.removeAttribute('id');
  for (const n of ghost.querySelectorAll('[id]')) n.removeAttribute('id');
  ghost.setAttribute('aria-hidden', 'true');
  ghost.setAttribute('inert', '');
  ghost.classList.add('io-ghost');
  ghost.dataset['state'] = 'open';
  if (pin) {
    ghost.style.position = 'fixed';
    ghost.style.margin = '0';
    ghost.style.left = `${rect.left}px`;
    ghost.style.top = `${rect.top}px`;
    ghost.style.width = `${rect.width}px`;
    ghost.style.height = `${rect.height}px`;
    ghost.style.boxSizing = 'border-box';
    // Same level as the .io-toasts container the live toast sat in.
    ghost.style.zIndex = '1000';
  }
  queueMicrotask(() => {
    if (el.isConnected) return;
    document.body.appendChild(ghost);
    for (const n of ghost.querySelectorAll<HTMLElement>('[data-ghost-scroll]'))
      n.scrollTop = Number(n.dataset['ghostScroll']);
    void ghost.offsetWidth;
    ghost.dataset['state'] = 'closed';
    const remove = () => ghost.remove();
    ghost.addEventListener('transitionend', (e) => {
      if (e.target === ghost || (e.target as HTMLElement).parentElement === ghost) remove();
    });
    setTimeout(remove, FALLBACK_MS);
  });
}
