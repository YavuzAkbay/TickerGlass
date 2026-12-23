/** Economic releases grouped by their New York date. Pure; the view formats the labels. */
import type { MacroItem } from './macroApi';

const DAY_MS = 86_400_000;
const ZONE = 'America/New_York';

// A zone, not a fixed offset: Intl applies US daylight saving time.
const dateParts = new Intl.DateTimeFormat('en-US', {
  timeZone: ZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});
const clock = new Intl.DateTimeFormat('en-US', {
  timeZone: ZONE,
  hour: 'numeric',
  minute: '2-digit',
});

/** New York date of an instant, `YYYY-MM-DD`. */
export function nyDay(sec: number): string {
  const parts = dateParts.formatToParts(sec * 1000);
  const get = (type: Intl.DateTimeFormatPartTypes) => parts.find((p) => p.type === type)?.value;
  return `${get('year')}-${get('month')}-${get('day')}`;
}

/** New York wall-clock time, `8:30 AM` (plain spaces). */
export function nyTime(sec: number): string {
  return clock.format(sec * 1000).replace(/\s/g, ' ');
}

export interface MacroDayGroup {
  /** New York date, `YYYY-MM-DD`. */
  day: string;
  /** Unix seconds of that date's 00:00 UTC (for the label, formatted in UTC). */
  t: number;
  /** Whole days from today in New York (0 = today, 1 = tomorrow, negative = past). */
  offset: number;
  items: MacroItem[];
}

/** Group by New York date, soonest first. `nowSec` anchors `offset`. */
export function groupByNyDay(items: readonly MacroItem[], nowSec: number): MacroDayGroup[] {
  const today = Date.parse(nyDay(nowSec));
  const groups: MacroDayGroup[] = [];
  for (const it of [...items].sort((a, b) => a.t - b.t)) {
    const day = nyDay(it.t);
    let g = groups[groups.length - 1];
    if (!g || g.day !== day) {
      const ms = Date.parse(day);
      g = { day, t: ms / 1000, offset: Math.round((ms - today) / DAY_MS), items: [] };
      groups.push(g);
    }
    g.items.push(it);
  }
  return groups;
}
