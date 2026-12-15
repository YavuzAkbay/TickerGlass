import type { BarColumns } from '@tickerglass/engine';

/** A symbol's daily bar on one calendar date, in its quote currency. */
export interface DayRange {
  /** `YYYY-MM-DD`. */
  date: string;
  low: number;
  high: number;
  close: number;
}

const DAY_MS = 86_400_000;
/** Ten years of trading days: older trades are not checked. */
export const MAX_DAY_BARS = 2600;
/** Slack around the range, so a rounded or slightly stale bar does not warn. */
export const RANGE_SLACK = 0.005;

/**
 * Calendar date of a daily bar. Its timestamp is the session's midnight in UTC or in the
 * exchange's zone, which for Asian markets falls on the previous UTC day; shifting by 12 h
 * lands every convention on the session's own date.
 */
export function barDate(t: number): string {
  return new Date(t * 1000 + DAY_MS / 2).toISOString().slice(0, 10);
}

/** The bar dated `date`, or null (holiday, weekend, outside the loaded history). */
export function findDay(
  bars: Pick<BarColumns, 'time' | 'low' | 'high' | 'close'>,
  date: string,
): DayRange | null {
  for (let i = bars.time.length - 1; i >= 0; i--) {
    const d = barDate(bars.time[i]!);
    if (d < date) return null;
    if (d !== date) continue;
    const low = bars.low[i]!;
    const high = bars.high[i]!;
    const close = bars.close[i]!;
    if (![low, high, close].every(Number.isFinite) || low <= 0 || high < low) return null;
    return { date, low, high, close };
  }
  return null;
}

/** Daily bars to request so the history reaches back to `date` (null: too old or bad date). */
export function barsNeeded(date: string, now: Date = new Date()): number | null {
  const t = Date.parse(`${date}T00:00:00Z`);
  if (!Number.isFinite(t)) return null;
  const days = Math.floor((now.getTime() - t) / DAY_MS);
  if (days < -1) return null;
  // ~5 trading days a week plus slack, rounded up to a bucket so nearby dates share a fetch.
  const want = Math.ceil((Math.max(days, 0) * 5) / 7) + 10;
  const bucket = [32, 128, 512, 1024, MAX_DAY_BARS].find((b) => b >= want);
  return bucket ?? null;
}

/** Whether `price` sits outside the day's range (with `RANGE_SLACK`). */
export function outsideRange(price: number, r: Pick<DayRange, 'low' | 'high'>): boolean {
  return price < r.low * (1 - RANGE_SLACK) || price > r.high * (1 + RANGE_SLACK);
}
