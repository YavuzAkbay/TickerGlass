import { create } from 'zustand';
import type { CalendarKind, CalendarScope } from './api';
import type { MacroImpact } from './macroApi';

export const CALENDAR_VIEWS = ['companies', 'economic'] as const;
export type CalendarView = (typeof CALENDAR_VIEWS)[number];

interface CalendarPrefs {
  view: CalendarView;
  /** Minimum impact of the economic view. */
  impact: MacroImpact;
  scope: CalendarScope;
  kinds: CalendarKind[];
  days: number;
  setScope: (scope: CalendarScope) => void;
  /** Flip one kind; the last one stays on. */
  toggleKind: (kind: CalendarKind) => void;
  setDays: (days: number) => void;
  setView: (view: CalendarView) => void;
  setImpact: (impact: MacroImpact) => void;
}

/** Calendar filters; kept while the panel is closed, not saved. */
export const useCalendarPrefs = create<CalendarPrefs>((set) => ({
  view: 'companies',
  impact: 'low',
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
  setView: (view) => set({ view }),
  setImpact: (impact) => set({ impact }),
}));
