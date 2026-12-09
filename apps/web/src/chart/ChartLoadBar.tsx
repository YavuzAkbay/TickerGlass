import { useEffect, useState } from 'react';
import { useStore } from 'zustand';
import type { ChartSession } from './session';

/** Loads shorter than this show nothing (no flicker on cache hits). */
const SHOW_AFTER_MS = 120;

/** A thin indeterminate line at the top of the pane while this chart loads data. */
export function ChartLoadBar({ session }: { session: ChartSession }) {
  const loading = useStore(session.info, (s) => s.loading);
  const [on, setOn] = useState(false);
  const [prevLoading, setPrevLoading] = useState(loading);
  if (prevLoading !== loading) {
    setPrevLoading(loading);
    if (!loading) setOn(false);
  }
  useEffect(() => {
    if (!loading) return;
    const timer = setTimeout(() => setOn(true), SHOW_AFTER_MS);
    return () => clearTimeout(timer);
  }, [loading]);
  return <div className="chart-loadbar" data-on={on ? '' : undefined} aria-hidden="true" />;
}
