import { useCallback, useEffect, useReducer, useRef, type ReactNode } from 'react';
import { isRailExpanded, RAIL_CLOSED, railReducer } from './rail-state';

/** Long enough that a pointer merely crossing the rail opens nothing. */
const OPEN_DELAY_MS = 150;

/**
 * Wraps the rail so that hovering it, or moving keyboard focus into it, slides names and
 * descriptions out over the content (nothing resizes). Escape or a click closes it until the
 * pointer or focus leaves. Disabled on phones and touch devices.
 */
export function RailFlyout({ enabled, children }: { enabled: boolean; children: ReactNode }) {
  const [state, dispatch] = useReducer(railReducer, RAIL_CLOSED);
  const timer = useRef<number | undefined>(undefined);
  const expanded = enabled && isRailExpanded(state);

  const cancelOpen = useCallback(() => window.clearTimeout(timer.current), []);
  useEffect(() => cancelOpen, [cancelOpen]);

  // Capture phase: the pointer can open the rail while focus is anywhere, and this Escape
  // must not also cancel a drawing or close the panel behind it.
  useEffect(() => {
    if (!expanded) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      e.stopPropagation();
      dispatch('dismiss');
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [expanded]);

  return (
    <div
      className="nav-fly"
      data-expanded={expanded || undefined}
      onPointerEnter={(e) => {
        // A held button is a drag (panel resize, chart pan) passing over, not a visit.
        if (!enabled || e.pointerType === 'touch' || e.buttons !== 0) return;
        cancelOpen();
        timer.current = window.setTimeout(() => dispatch('hover'), OPEN_DELAY_MS);
      }}
      onPointerLeave={() => {
        cancelOpen();
        dispatch('leave');
      }}
      onFocus={(e) => {
        // Clicks and taps focus too; only keyboard focus opens the rail.
        if (enabled && e.target.matches(':focus-visible')) dispatch('focus');
      }}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget)) dispatch('blur');
      }}
      onClick={(e) => {
        // React bubbles portal events (the desk menu) here too; only the rail's own count.
        const target = e.target as Element;
        if (!e.currentTarget.contains(target) || !target.closest('button')) return;
        cancelOpen();
        dispatch('dismiss');
      }}
    >
      {children}
    </div>
  );
}
