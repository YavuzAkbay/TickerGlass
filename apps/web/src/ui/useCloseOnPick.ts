import { useEffect, useRef } from 'react';
import { useChartView } from '../store/chartView';

/**
 * Close a sheet when the user picks another chart symbol while it is open. A pick is a
 * change made while a click or Enter is being handled; replay, sync and async loads change
 * the symbol outside of one and leave the sheet alone.
 */
export function useCloseOnPick(active: boolean, close: () => void): void {
  const closeRef = useRef(close);
  useEffect(() => {
    closeRef.current = close;
  });
  useEffect(() => {
    if (!active) return;
    let picking = false;
    const mark = (e: Event) => {
      if (e instanceof KeyboardEvent && e.key !== 'Enter') return;
      picking = true;
      setTimeout(() => (picking = false), 0);
    };
    window.addEventListener('click', mark, true);
    window.addEventListener('keydown', mark, true);
    const off = useChartView.subscribe((s, prev) => {
      if (picking && s.symbol !== prev.symbol) closeRef.current();
    });
    return () => {
      window.removeEventListener('click', mark, true);
      window.removeEventListener('keydown', mark, true);
      off();
    };
  }, [active]);
}
