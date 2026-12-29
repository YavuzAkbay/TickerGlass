/** Whether the page's day chart is shown, remembered in this browser. */
import { create } from 'zustand';
import { persist } from 'zustand/middleware';

interface DayChartPrefs {
  shown: boolean;
  toggle: () => void;
}

export const useDayChartPrefs = create<DayChartPrefs>()(
  persist((set) => ({ shown: true, toggle: () => set((s) => ({ shown: !s.shown })) }), {
    name: 'tickerglass-watchlist-daychart',
    version: 1,
    partialize: (s) => ({ shown: s.shown }),
    merge: (persisted, current) => ({
      ...current,
      shown: (persisted as { shown?: unknown } | null | undefined)?.shown !== false,
    }),
  }),
);
