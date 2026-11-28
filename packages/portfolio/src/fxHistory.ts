import type { DailyClose } from './types';

/**
 * Base-currency units per 1 unit of `ccy` on the day of the ISO timestamp `time` (last daily
 * close on or before that UTC day), or undefined when unknown. Not called for the base itself.
 */
export type HistoricalFx = (ccy: string, time: string) => number | undefined;

const DAY_MS = 86_400_000;
const DAY_S = 86_400;

/**
 * Offset applied to a daily bar's timestamp before taking its UTC day. Yahoo stamps a bar at the
 * session's local start, which for London FX is 23:00 UTC of the previous day in summer (Sydney
 * 23:00, Auckland 21:00): flooring would land one day early. Six hours moves those onto the
 * session's day, while US sessions (13:30-14:30 UTC) and Tokyo/London (00:00-08:00) keep theirs.
 */
const BAR_DAY_SHIFT_S = 6 * 3600;

/** UTC day number (days since the epoch) of a daily bar stamped `t` (unix seconds). */
export function barDay(t: number): number {
  return Math.floor((t + BAR_DAY_SHIFT_S) / DAY_S);
}

interface Daily {
  days: number[];
  vals: number[];
}

function prepare(bars: DailyClose[] | undefined): Daily {
  const sorted = (bars ?? [])
    .filter((b) => Number.isFinite(b.t) && Number.isFinite(b.c) && b.c > 0)
    .map((b) => ({ day: barDay(b.t), c: b.c }))
    .sort((a, b) => a.day - b.day);
  const out: Daily = { days: [], vals: [] };
  for (const b of sorted) {
    if (out.days[out.days.length - 1] === b.day) out.vals[out.vals.length - 1] = b.c;
    else {
      out.days.push(b.day);
      out.vals.push(b.c);
    }
  }
  return out;
}

/**
 * Lookup over daily FX closes keyed by currency (each series gives base units per 1 unit of the
 * currency, as `performance()` takes them). A day without a bar (weekend, holiday) uses the
 * nearest previous close; a day before the first bar, an unknown currency or an unparseable time
 * gives undefined so the caller can fall back to the current rate.
 */
export function historicalFxFromSeries(
  series: Record<string, DailyClose[] | undefined>,
): HistoricalFx {
  const cache = new Map<string, Daily>();
  return (ccy, time) => {
    const ms = Date.parse(time);
    if (Number.isNaN(ms)) return undefined;
    let d = cache.get(ccy);
    if (!d) {
      d = prepare(series[ccy]);
      cache.set(ccy, d);
    }
    const day = Math.floor(ms / DAY_MS);
    // Last index with days[i] <= day.
    let lo = 0;
    let hi = d.days.length - 1;
    let found = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if ((d.days[mid] as number) <= day) {
        found = mid;
        lo = mid + 1;
      } else hi = mid - 1;
    }
    return found >= 0 ? d.vals[found] : undefined;
  };
}
