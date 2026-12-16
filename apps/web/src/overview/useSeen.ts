import { useEffect, useState, type RefObject } from 'react';

/** True once `ref`'s element has been in the viewport (latched: it never goes back). */
export function useSeen(ref: RefObject<HTMLElement | null>): boolean {
  // No observer (old engines): treat it as seen.
  const [seen, setSeen] = useState(() => typeof IntersectionObserver === 'undefined');
  useEffect(() => {
    const el = ref.current;
    if (!el || seen) return;
    const io = new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting)) {
        setSeen(true);
        io.disconnect();
      }
    });
    io.observe(el);
    return () => io.disconnect();
  }, [ref, seen]);
  return seen;
}
