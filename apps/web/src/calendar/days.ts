/** Calendar items grouped by day. Pure; the panel formats the labels. */
import type { CalendarItem } from './api';

const DAY_S = 86_400;

export interface DayGroup {
  /** UTC date, `YYYY-MM-DD`. */
  day: string;
  /** Unix seconds of that day's 00:00 UTC. */
  t: number;
  /** Whole days from today (0 = today, 1 = tomorrow, negative = past). */
  offset: number;
  items: CalendarItem[];
}

/**
 * Group `items` by UTC date (provider dates are dates, not instants: local time would
 * move them a day in the Americas), days ascending, items in their given order.
 * `nowSec` anchors `offset`.
 */
export function groupByDay(items: readonly CalendarItem[], nowSec: number): DayGroup[] {
  const today = Math.floor(nowSec / DAY_S);
  const sorted = [...items].sort((a, b) => a.t - b.t);
  const groups: DayGroup[] = [];
  for (const it of sorted) {
    const d = Math.floor(it.t / DAY_S);
    let g = groups[groups.length - 1];
    if (!g || g.t !== d * DAY_S) {
      g = {
        day: new Date(d * DAY_S * 1000).toISOString().slice(0, 10),
        t: d * DAY_S,
        offset: d - today,
        items: [],
      };
      groups.push(g);
    }
    g.items.push(it);
  }
  return groups;
}
