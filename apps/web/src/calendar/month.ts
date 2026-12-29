/**
 * The month view's model: company and economic events bucketed by date, the months they can fill,
 * the days the agenda lists and what the server could not send. Pure; a day is a `YYYY-MM-DD`
 * string, a month `YYYY-MM`.
 */
import type { CalendarItem } from './api';
import type { MacroItem } from './macroApi';
import { nyDay } from './macroDays';

const DAY_MS = 86_400_000;
/** Longest range both endpoints accept: dates from yesterday to 89 days ahead. */
export const HORIZON_DAYS = 90;
/** Day groups the agenda shows at most, the chosen day included. */
export const AGENDA_DAYS = 7;

export const addDays = (day: string, n: number): string =>
  new Date(Date.parse(day) + n * DAY_MS).toISOString().slice(0, 10);

/** Whole days from `from` to `to`. */
export const daysBetween = (from: string, to: string): number =>
  Math.round((Date.parse(to) - Date.parse(from)) / DAY_MS);

/** 0 = Monday. */
export const weekday = (day: string): number => (new Date(day).getUTCDay() + 6) % 7;

/** Company dates are dates, not instants: local time would move them a day in the Americas. */
export const utcDay = (sec: number): string => new Date(sec * 1000).toISOString().slice(0, 10);

export const monthOf = (day: string): string => day.slice(0, 7);

export const firstDay = (month: string): string => `${month}-01`;

export function addMonths(month: string, n: number): string {
  const d = new Date(firstDay(month));
  d.setUTCMonth(d.getUTCMonth() + n);
  return d.toISOString().slice(0, 7);
}

export const lastDay = (month: string): string => addDays(firstDay(addMonths(month, 1)), -1);

/** The same day number `n` months on, or that month's last day when it is shorter. */
export function shiftMonths(day: string, n: number): string {
  const month = addMonths(monthOf(day), n);
  const same = `${month}-${day.slice(8)}`;
  const last = lastDay(month);
  return same > last ? last : same;
}

/** Every month with a day within the horizon, this month first. */
export function monthsFrom(today: string): string[] {
  const last = monthOf(addDays(today, HORIZON_DAYS - 1));
  const out: string[] = [];
  for (let m = monthOf(today); m <= last; m = addMonths(m, 1)) out.push(m);
  return out;
}

/** The month as Monday-first weeks; null where a week reaches into another month. */
export function monthGrid(month: string): (string | null)[][] {
  const first = firstDay(month);
  const length = Number(lastDay(month).slice(8));
  const cells: (string | null)[] = [
    ...Array<null>(weekday(first)).fill(null),
    ...Array.from({ length }, (_, i) => addDays(first, i)),
  ];
  while (cells.length % 7) cells.push(null);
  return Array.from({ length: cells.length / 7 }, (_, i) => cells.slice(i * 7, i * 7 + 7));
}

/** Rows the first page shows at least. */
const MIN_WEEKS = 5;

export const weekStart = (day: string): string => addDays(day, -weekday(day));

/**
 * The weeks one page of the calendar shows. The current month starts at this week, as nothing is
 * listed for the days before, and late in the month runs on into the next one.
 */
export function pageGrid(month: string, today: string): (string | null)[][] {
  const grid = monthGrid(month);
  if (month !== monthOf(today)) return grid;
  const left = grid.filter((week) => week.some((d) => d && d >= weekStart(today)));
  if (left.length >= MIN_WEEKS) return left;
  const from = weekStart(today);
  return Array.from({ length: MIN_WEEKS }, (_, w) =>
    Array.from({ length: 7 }, (_, i) => addDays(from, w * 7 + i)),
  );
}

/**
 * Where a key takes the focus in the grid, kept between `first` and the end of `months`; null for other keys. Home and End
 * stop at the edges of the month, whose neighbours are not drawn.
 */
export function moveDay(
  key: string,
  day: string,
  months: readonly string[],
  first = firstDay(months[0]!),
): string | null {
  const month = monthOf(day);
  const later = (a: string, b: string) => (a > b ? a : b);
  const earlier = (a: string, b: string) => (a < b ? a : b);
  const to =
    key === 'ArrowLeft'
      ? addDays(day, -1)
      : key === 'ArrowRight'
        ? addDays(day, 1)
        : key === 'ArrowUp'
          ? addDays(day, -7)
          : key === 'ArrowDown'
            ? addDays(day, 7)
            : key === 'Home'
              ? later(addDays(day, -weekday(day)), firstDay(month))
              : key === 'End'
                ? earlier(addDays(day, 6 - weekday(day)), lastDay(month))
                : key === 'PageUp'
                  ? shiftMonths(day, -1)
                  : key === 'PageDown'
                    ? shiftMonths(day, 1)
                    : null;
  if (to === null) return null;
  return earlier(later(to, first), lastDay(months[months.length - 1]!));
}

export interface DayEvents {
  economic: MacroItem[];
  companies: CalendarItem[];
}

export const NO_EVENTS: DayEvents = { economic: [], companies: [] };

export const eventCount = (d: DayEvents): number => d.economic.length + d.companies.length;

/** Company events by UTC date, releases by New York date and time of day. */
export function bucketByDay(
  companies: readonly CalendarItem[],
  economic: readonly MacroItem[],
): Map<string, DayEvents> {
  const out = new Map<string, DayEvents>();
  const at = (day: string): DayEvents => {
    let d = out.get(day);
    if (!d) out.set(day, (d = { economic: [], companies: [] }));
    return d;
  };
  for (const it of companies) at(utcDay(it.t)).companies.push(it);
  for (const it of [...economic].sort((a, b) => a.t - b.t)) at(nyDay(it.t)).economic.push(it);
  return out;
}

/** The chosen day, empty or not, then the next days that have events. */
export function agendaDays(days: ReadonlyMap<string, DayEvents>, from: string): string[] {
  const later = [...days.keys()].filter((d) => d > from).sort();
  return [from, ...later].slice(0, AGENDA_DAYS);
}

/** Held or watched first, then the larger market cap (unknown last), then the symbol. */
export function rankCompanies(
  items: readonly CalendarItem[],
  isMine: (symbol: string) => boolean,
): CalendarItem[] {
  return [...items].sort(
    (a, b) =>
      Number(isMine(b.symbol)) - Number(isMine(a.symbol)) ||
      (b.mcap ?? -1) - (a.mcap ?? -1) ||
      a.symbol.localeCompare(b.symbol),
  );
}

/** A day's lines in the large calendar: what matters most first. */
export function cellEntries(
  events: DayEvents,
  isMine: (symbol: string) => boolean,
): (MacroItem | CalendarItem)[] {
  const ranked = rankCompanies(events.companies, isMine);
  return [
    ...events.economic.filter((e) => e.impact === 'high'),
    ...ranked.filter((c) => isMine(c.symbol)),
    ...events.economic.filter((e) => e.impact !== 'high'),
    ...ranked.filter((c) => !isMine(c.symbol)),
  ];
}

/**
 * The server returns at most `limit` company dates, soonest first: a full answer stops partway
 * through its last day. Null when nothing was cut off.
 */
export function cutoffDay(items: readonly CalendarItem[], limit: number): string | null {
  const last = items.at(-1);
  return items.length >= limit && last ? utcDay(last.t) : null;
}

/** Why a day's list may be incomplete: before the range, after it, or cut by the item limit. */
export type Coverage = 'past' | 'later' | 'cut' | 'partial' | 'full';

export function coverage(day: string, today: string, cutoff: string | null): Coverage {
  const offset = daysBetween(today, day);
  // The servers start at yesterday.
  if (offset < -1) return 'past';
  if (offset >= HORIZON_DAYS) return 'later';
  if (cutoff !== null && day > cutoff) return 'cut';
  return day === cutoff ? 'partial' : 'full';
}
