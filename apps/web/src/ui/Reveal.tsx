import { useRef, useState, type ReactNode } from 'react';
import { usePresence } from './usePresence';

/**
 * Inline content that appears and leaves with `open`: its height and opacity ease, so what sits
 * below slides instead of jumping. Interruptible (CSS transition), quicker on the way out, and
 * instant when it is already open on mount or under reduced motion.
 */
export function Reveal({
  open,
  className,
  children,
}: {
  open: boolean;
  className?: string;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const { mounted, state } = usePresence(open, ref);
  // Open since the first render: nothing appeared, so nothing should move.
  const [untouched, setUntouched] = useState(open);
  if (untouched && !open) setUntouched(false);
  // The last content stays while it leaves (callers usually have nothing to show by then).
  const [last, setLast] = useState(children);
  if (open && last !== children) setLast(children);

  if (!mounted) return null;
  return (
    <div
      ref={ref}
      className={`io-reveal${className ? ` ${className}` : ''}`}
      data-state={untouched ? 'open' : state}
      inert={!open}
    >
      <div className="io-reveal-in">{open ? children : last}</div>
    </div>
  );
}
