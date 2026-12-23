import { useEffect, useRef } from 'react';
import { isDesktop } from '../desktop';
import { createBackStack, type BackStack } from './backStack';
import { MOBILE_QUERY, useIsMobile } from './useMediaQuery';

let shared: BackStack | null = null;

function backStack(): BackStack {
  return (shared ??= createBackStack({
    history: window.history,
    onPop: (listener) => {
      window.addEventListener('popstate', listener);
      return () => window.removeEventListener('popstate', listener);
    },
    onGesture: (listener) => {
      // Escape carries no user activation.
      const gesture = (e: Event) => {
        if (!(e instanceof KeyboardEvent) || e.key !== 'Escape') listener();
      };
      window.addEventListener('click', gesture, true);
      window.addEventListener('keydown', gesture, true);
      return () => {
        window.removeEventListener('click', gesture, true);
        window.removeEventListener('keydown', gesture, true);
      };
    },
    enabled: () => !isDesktop() && !!window.matchMedia?.(MOBILE_QUERY).matches,
    defer: (fn, ms) => void setTimeout(fn, ms),
  }));
}

/**
 * While `active`, a layer the phone's Back button closes through `close` (the same path as
 * its close button, so confirms still apply). Layers are tracked at every width, in the
 * order they opened; only phones (never the desktop app) give them history entries.
 */
export function useBackLayer(active: boolean, close: () => void): void {
  const closeRef = useRef(close);
  useEffect(() => {
    closeRef.current = close;
  });
  useEffect(() => (active ? backStack().add(() => closeRef.current()) : undefined), [active]);
}

/**
 * Keep history in step when the window crosses the phone query, and drop entries left over
 * from layers that were open before a reload.
 */
export function useBackStackSync(): void {
  const mobile = useIsMobile();
  useEffect(() => backStack().sync(), [mobile]);
}
