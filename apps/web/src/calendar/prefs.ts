import { create } from 'zustand';
import type { CalendarKind, CalendarScope } from './api';

interface CalendarPrefs {
  scope: CalendarScope;
  kinds: CalendarKind[];
  days: number;
  setScope: (scope: CalendarScope) => void;
  /** Flip one kind; the last one stays on. */
  toggleKind: (kind: CalendarKind) => void;
  setDays: (days: number) => void;
}

/** Calendar filters; kept while the panel is closed, not saved. */
export const useCalendarPrefs = create<CalendarPrefs>((set) => ({
  scope: 'watchlists',
  kinds: ['earnings', 'dividend'],
  days: 30,
  setScope: (scope) => set({ scope }),
  toggleKind: (kind) =>
    set((s) => {
      if (!s.kinds.includes(kind)) return { kinds: [...s.kinds, kind] };
      return s.kinds.length > 1 ? { kinds: s.kinds.filter((k) => k !== kind) } : s;
    }),
  setDays: (days) => set({ days }),
}));
