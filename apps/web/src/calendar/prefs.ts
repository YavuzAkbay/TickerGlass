import { create } from 'zustand';
import { CALENDAR_KINDS, type CalendarKind, type CalendarScope } from './api';
import type { MacroImpact } from './macroApi';

export const EVENT_TYPES = ['economic', ...CALENDAR_KINDS] as const;
export type EventType = 'economic' | CalendarKind;

interface CalendarPrefs {
  /** Minimum impact of the economic releases: everything, or only the important ones. */
  impact: Extract<MacroImpact, 'low' | 'high'>;
  scope: CalendarScope;
  types: EventType[];
  /** The chosen day; null follows today. */
  day: string | null;
  /** A month browsed with the keyboard; null shows the chosen day's. */
  month: string | null;
  setScope: (scope: CalendarScope) => void;
  /** Flip one event type; the last one stays on. */
  toggleType: (type: EventType) => void;
  setImpact: (impact: CalendarPrefs['impact']) => void;
  selectDay: (day: string | null) => void;
  showMonth: (month: string) => void;
}

/** Calendar filters and the chosen day; kept while the panel is closed, not saved. */
export const useCalendarPrefs = create<CalendarPrefs>((set) => ({
  impact: 'low',
  scope: 'watchlists',
  types: [...EVENT_TYPES],
  day: null,
  month: null,
  setScope: (scope) => set({ scope }),
  toggleType: (type) =>
    set((s) => {
      if (!s.types.includes(type)) return { types: [...s.types, type] };
      return s.types.length > 1 ? { types: s.types.filter((k) => k !== type) } : s;
    }),
  setImpact: (impact) => set({ impact }),
  selectDay: (day) => set({ day, month: null }),
  showMonth: (month) => set({ month }),
}));
