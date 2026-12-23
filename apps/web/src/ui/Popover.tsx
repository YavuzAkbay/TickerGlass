import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type MouseEvent,
  type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';
import { useBackLayer } from './useBackLayer';
import { useIsMobile } from './useMediaQuery';
import { usePresence } from './usePresence';
import { useSwipeDown } from './useSwipeDown';

export type Placement = 'bottom-start' | 'bottom-end' | 'right-start' | 'left-start' | 'top-start';

interface Props {
  /** Element to anchor to, or a fixed point (context menus). */
  anchor: HTMLElement | { x: number; y: number } | null;
  open: boolean;
  onClose: () => void;
  placement?: Placement | undefined;
  children: ReactNode;
  className?: string;
  /** Elements whose clicks don't count as "outside" (e.g. the trigger button). */
  ignore?: (HTMLElement | null)[];
  /** On phones render as a bottom action sheet (with a dimmed backdrop) instead of anchored. */
  sheet?: boolean;
  /** Unmount immediately on close instead of playing the exit (e.g. a sibling submenu took over). */
  instantExit?: boolean;
}

let insetProbe: HTMLDivElement | null = null;
/** Current safe-area insets in px (0 where unsupported). */
function safeInsets(): { top: number; bottom: number; left: number; right: number } {
  if (!insetProbe) {
    insetProbe = document.createElement('div');
    insetProbe.style.cssText =
      'position:fixed;visibility:hidden;pointer-events:none;padding:env(safe-area-inset-top) env(safe-area-inset-right) env(safe-area-inset-bottom) env(safe-area-inset-left)';
  }
  if (!insetProbe.isConnected) document.body.appendChild(insetProbe);
  const cs = getComputedStyle(insetProbe);
  return {
    top: parseFloat(cs.paddingTop) || 0,
    right: parseFloat(cs.paddingRight) || 0,
    bottom: parseFloat(cs.paddingBottom) || 0,
    left: parseFloat(cs.paddingLeft) || 0,
  };
}

/** Floating panel in a portal, positioned next to an anchor and kept on screen.
 * Closes on outside pointerdown and Escape. */
export function Popover({
  anchor,
  open,
  onClose,
  placement = 'bottom-start',
  children,
  className,
  ignore,
  sheet,
  instantExit,
}: Props) {
  const mobile = useIsMobile();
  const asSheet = !!sheet && mobile;
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number; origin: string } | null>(null);
  const { mounted, state } = usePresence(open && !!anchor, ref, !instantExit);
  // While the exit plays the parent may already have cleared its content and anchor
  // (context menus): keep showing what was last open.
  const [last, setLast] = useState({ children, anchor });
  if (open && anchor && (last.children !== children || last.anchor !== anchor))
    setLast({ children, anchor });
  const shown = open && anchor ? { children, anchor } : last;
  useBackLayer(open && !!anchor, onClose);
  const swipe = useSwipeDown(onClose);

  // A long press opens a menu under the finger: the release must not pick from it (or hit the
  // backdrop). Pointer clicks count only after a press that started while this was open.
  const pressed = useRef(false);
  useLayoutEffect(() => {
    if (!open || !anchor) return;
    pressed.current = false;
    if (ref.current) ref.current.style.translate = '';
    const down = () => {
      pressed.current = true;
    };
    window.addEventListener('pointerdown', down, true);
    return () => window.removeEventListener('pointerdown', down, true);
  }, [open, anchor]);
  const swallowStaleClick = (e: MouseEvent) => {
    // Keyboard and scripted clicks have no press to wait for (detail 0).
    if (pressed.current || e.detail === 0) return;
    e.preventDefault();
    e.stopPropagation();
  };

  useLayoutEffect(() => {
    if (!open || !anchor || !ref.current || asSheet) return;
    const el = ref.current;
    const w = el.offsetWidth;
    const h = el.offsetHeight;
    const inset = safeInsets();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    let left: number;
    let top: number;
    // Which corner of the panel sits at the anchor: the scale/fade grows from there.
    let originX = 'left';
    let originY = 'top';
    if ('getBoundingClientRect' in anchor) {
      const r = anchor.getBoundingClientRect();
      if (placement === 'right-start') {
        left = r.right + 4;
        top = r.top;
        if (left + w > vw) left = r.left - w - 4;
        if (left < r.left) originX = 'right';
      } else if (placement === 'left-start') {
        left = r.left - w - 4;
        top = r.top;
        if (left < 0) left = r.right + 4;
        else originX = 'right';
      } else if (placement === 'top-start') {
        left = r.left;
        top = r.top - h - 4;
        if (top < 0) top = r.bottom + 4;
        else originY = 'bottom';
      } else {
        left = placement === 'bottom-end' ? r.right - w : r.left;
        if (placement === 'bottom-end') originX = 'right';
        top = r.bottom + 4;
        if (top + h > vh) {
          top = r.top - h - 4;
          originY = 'bottom';
        }
      }
    } else {
      left = anchor.x;
      top = anchor.y;
      if (left + w > vw) {
        left = anchor.x - w;
        originX = 'right';
      }
      if (top + h > vh) {
        top = anchor.y - h;
        originY = 'bottom';
      }
    }
    setPos({
      origin: `${originY} ${originX}`,
      left: Math.max(4 + inset.left, Math.min(left, vw - w - 4 - inset.right)),
      top: Math.max(4 + inset.top, Math.min(top, vh - h - 4 - inset.bottom)),
    });
  }, [open, anchor, placement, children, asSheet]);

  useEffect(() => {
    if (!open) return;
    const down = (e: PointerEvent) => {
      const t = e.target as Node;
      if (ref.current?.contains(t)) return;
      if (ignore?.some((el) => el?.contains(t))) return;
      // Clicks inside nested popovers (submenus) are portaled elsewhere.
      if ((t as HTMLElement).closest?.('.io-popover, .io-popover-backdrop')) return;
      onClose();
    };
    const key = (e: KeyboardEvent) => {
      // Elements marked data-own-escape (inline forms) handle Escape themselves.
      if ((e.target as HTMLElement | null)?.closest?.('[data-own-escape]')) return;
      if (e.key === 'Escape') {
        e.stopPropagation();
        onClose();
      }
    };
    const blur = () => onClose();
    window.addEventListener('pointerdown', down, true);
    window.addEventListener('keydown', key, true);
    window.addEventListener('blur', blur);
    return () => {
      window.removeEventListener('pointerdown', down, true);
      window.removeEventListener('keydown', key, true);
      window.removeEventListener('blur', blur);
    };
  }, [open, onClose, ignore]);

  if (!mounted) return null;
  const live = open && !!anchor;
  return createPortal(
    <>
      {asSheet ? (
        <div
          className="io-popover-backdrop"
          data-state={state}
          onClickCapture={swallowStaleClick}
          onClick={live ? onClose : undefined}
        />
      ) : null}
      <div
        ref={ref}
        className={`io-popover ${asSheet ? 'io-sheet ' : ''}${className ?? ''}`}
        data-state={state}
        inert={!live}
        onClickCapture={swallowStaleClick}
        style={
          asSheet
            ? undefined
            : pos
              ? ({ left: pos.left, top: pos.top, '--io-origin': pos.origin } as CSSProperties)
              : { left: -9999, top: -9999 }
        }
      >
        {asSheet ? <div className="io-sheet-grab" aria-hidden="true" {...swipe} /> : null}
        {shown.children}
      </div>
    </>,
    document.body,
  );
}
