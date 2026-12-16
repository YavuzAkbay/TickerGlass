/**
 * Relative Rotation Graph math (pure). JdK's RS-Ratio / RS-Momentum formula is proprietary; this
 * is an open approximation, documented in docs/overview.md:
 *
 *   rs          = 100 x close / benchmark close
 *   RS-Ratio    = 100 + z(rs, n)            (rolling z-score over n periods)
 *   RS-Momentum = 100 + z(change of RS-Ratio, n)
 *
 * Both centre on 100 and are comparable across symbols.
 */
import type { DailyClose } from '@tickerglass/portfolio';

export type RrgFrame = 'weekly' | 'daily';
export type Quadrant = 'leading' | 'weakening' | 'lagging' | 'improving';

/** Rolling window of each timeframe (periods). */
export const WINDOW: Record<RrgFrame, number> = { weekly: 10, daily: 14 };

const DAY = 86_400;
/**
 * Daily bars are stamped at the session start, which for some markets is late the evening before
 * in UTC (London FX in summer: 23:00). Six hours moves those onto the session's day while US
 * sessions (13:30-14:30 UTC) keep theirs (the same rule as the portfolio's `barDay`).
 */
const SHIFT = 6 * 3600;

/** Session day number (days since the epoch) of a daily bar stamped `t` (unix seconds). */
export const dayOf = (t: number): number => Math.floor((t + SHIFT) / DAY);

/** Monday-based week number of a day number (1970-01-01 was a Thursday). */
export const weekOfDay = (day: number): number => Math.floor((day + 3) / 7);
/** Monday-based week number of a timestamp. */
export const weekOf = (t: number): number => weekOfDay(dayOf(t));

/** The last item of every week (input ascending by `day`). */
export function lastOfEachWeek<T extends { day: number }>(items: readonly T[]): T[] {
  const out: T[] = [];
  for (const it of items) {
    const prev = out[out.length - 1];
    if (prev && weekOfDay(prev.day) === weekOfDay(it.day)) out[out.length - 1] = it;
    else out.push(it);
  }
  return out;
}

export interface DayClose {
  t: number;
  day: number;
  c: number;
}

/** Ascending, finite, positive closes with one bar per session day (the later bar wins). */
export function cleanCloses(closes: readonly DailyClose[]): DayClose[] {
  const sorted = closes
    .filter((b) => Number.isFinite(b.t) && Number.isFinite(b.c) && b.c > 0)
    .map((b) => ({ t: b.t, day: dayOf(b.t), c: b.c }))
    .sort((a, b) => a.t - b.t);
  const out: DayClose[] = [];
  for (const b of sorted) {
    if (out.length && out[out.length - 1]!.day === b.day) out[out.length - 1] = b;
    else out.push(b);
  }
  return out;
}

export interface Pair {
  /** Benchmark bar time. */
  t: number;
  day: number;
  /** Member close. */
  c: number;
  /** Benchmark close. */
  b: number;
}

/** A member close older than this (calendar days) is never carried onto a later benchmark day. */
export const MAX_FILL_DAYS = 4;

/**
 * Member closes on the benchmark's session days. A member bar on the same day is used as is; a
 * day the member skipped (holiday of one market) is filled once from its previous close, and only
 * if that close is at most `MAX_FILL_DAYS` old. Benchmark days with no usable member close are left
 * out. Output keeps the benchmark's timestamps.
 */
export function alignToBenchmark(bench: readonly DayClose[], member: readonly DayClose[]): Pair[] {
  const out: Pair[] = [];
  let j = -1;
  let filled = -1;
  for (const bar of bench) {
    while (j + 1 < member.length && member[j + 1]!.day <= bar.day) j++;
    if (j < 0) continue;
    const m = member[j]!;
    if (m.day !== bar.day) {
      if (filled === j || bar.day - m.day > MAX_FILL_DAYS) continue;
      filled = j;
    }
    out.push({ t: bar.t, day: bar.day, c: m.c, b: bar.c });
  }
  return out;
}

/** Rolling z-score of `x` over `n` values (population deviation); NaN before a full window. */
export function rollingZ(x: readonly number[], n: number): number[] {
  const out: number[] = Array.from({ length: x.length }, () => NaN);
  if (n < 2) return out;
  for (let i = n - 1; i < x.length; i++) {
    let sum = 0;
    let ok = true;
    for (let k = i - n + 1; k <= i; k++) {
      const v = x[k]!;
      if (!Number.isFinite(v)) ok = false;
      sum += v;
    }
    if (!ok) continue;
    const mean = sum / n;
    let ss = 0;
    for (let k = i - n + 1; k <= i; k++) ss += (x[k]! - mean) ** 2;
    const sd = Math.sqrt(ss / n);
    out[i] = sd > 1e-12 ? (x[i]! - mean) / sd : 0;
  }
  return out;
}

export interface RrgPoint {
  t: number;
  ratio: number;
  mom: number;
}

/** RS-Ratio and RS-Momentum of every period where both exist (first index 2n - 1). */
export function rrgSeries(pairs: readonly Pair[], n: number): RrgPoint[] {
  const rs = pairs.map((p) => (100 * p.c) / p.b);
  const ratio = rollingZ(rs, n).map((z) => 100 + z);
  const change = ratio.map((r, i) => (i > 0 ? r - ratio[i - 1]! : NaN));
  const mom = rollingZ(change, n).map((z) => 100 + z);
  const out: RrgPoint[] = [];
  for (let i = 0; i < pairs.length; i++) {
    if (Number.isFinite(ratio[i]) && Number.isFinite(mom[i]))
      out.push({ t: pairs[i]!.t, ratio: ratio[i]!, mom: mom[i]! });
  }
  return out;
}

/** Periods of history a symbol needs to draw a head and `tail` tail points. */
export const minHistory = (frame: RrgFrame, tail: number): number => 2 * WINDOW[frame] + tail;

export type RrgResult =
  | { symbol: string; points: RrgPoint[]; partial: boolean }
  | { symbol: string; points: null; partial: false };

/**
 * True when the weekly head is the current, unfinished week (`now` is a Monday to Friday of the
 * week of the last bucket). The in-progress week stays the head, as charting tools show it.
 */
export function isWeekToDate(lastT: number, nowS: number): boolean {
  const today = dayOf(nowS);
  const weekday = (((today + 3) % 7) + 7) % 7; // 0 = Monday
  return weekOf(lastT) === weekOfDay(today) && weekday <= 4;
}

/**
 * The tail (`tail` + 1 points, head last) of `member` against `bench`, or `points: null` when the
 * history is too short. Inputs are daily closes; weekly resamples the aligned pairs.
 */
export function computeRrg(
  symbol: string,
  bench: readonly DailyClose[],
  member: readonly DailyClose[],
  frame: RrgFrame,
  tail: number,
  nowS: number = Date.now() / 1000,
): RrgResult {
  const daily = alignToBenchmark(cleanCloses(bench), cleanCloses(member));
  const pairs = frame === 'weekly' ? lastOfEachWeek(daily) : daily;
  if (pairs.length < minHistory(frame, tail)) return { symbol, points: null, partial: false };
  const series = rrgSeries(pairs, WINDOW[frame]);
  if (series.length < tail + 1) return { symbol, points: null, partial: false };
  const points = series.slice(series.length - tail - 1);
  return { symbol, points, partial: frame === 'weekly' && isWeekToDate(points[tail]!.t, nowS) };
}

/** Quadrant of a point; the 100 lines belong to the stronger side. */
export function quadrantOf(p: Pick<RrgPoint, 'ratio' | 'mom'>): Quadrant {
  if (p.ratio >= 100) return p.mom >= 100 ? 'leading' : 'weakening';
  return p.mom >= 100 ? 'improving' : 'lagging';
}

/**
 * Half-width of an axis centred on 100 that holds every value, with 12 % padding, at least
 * `floor` so a flat set does not zoom into noise.
 */
export function axisExtent(values: readonly number[], floor = 1): number {
  let m = 0;
  for (const v of values) if (Number.isFinite(v)) m = Math.max(m, Math.abs(v - 100));
  return Math.max(floor, m * 1.12);
}

/** Ticks (multiples of a 0.1, 0.2, 0.5, 1, 2, 5, ... step, so 100 is one) inside 100 +/- `extent`, 4 to 6 of them. */
export function niceTicks(extent: number): { values: number[]; decimals: number } {
  const steps = [0.1, 0.2, 0.5, 1, 2, 5, 10, 20, 50];
  const step = steps.find((s) => (2 * extent) / s <= 6) ?? 100;
  const lo = 100 - extent;
  const hi = 100 + extent;
  const values: number[] = [];
  for (let k = Math.ceil(lo / step - 1e-9); k * step <= hi + 1e-9; k++)
    values.push(Number((k * step).toFixed(6)));
  return { values, decimals: step < 1 ? 1 : 0 };
}
