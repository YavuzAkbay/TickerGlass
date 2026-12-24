/** What the card of a statistic shows for one of its published values. */
import type { Every, SeriesForm } from './api';

export interface Point {
  /** Unix seconds of the first day of the month (or quarter). */
  time: number;
  value: number;
}

export interface Reading {
  value: string;
  /** `Nov 2026`, or `Q4 2026`. */
  period: string;
  /** From the value before, and since when; null for the first one. */
  change: { text: string; dir: 1 | -1 | 0; since: string } | null;
  /** From the same period a year earlier; null when that one is not loaded or not published. */
  year: string | null;
}

export function periodLabel(time: number, every: Every): string {
  const day = new Date(time * 1000);
  if (every === 'quarter')
    return `Q${Math.floor(day.getUTCMonth() / 3) + 1} ${day.getUTCFullYear()}`;
  return day.toLocaleDateString('en-US', {
    month: 'short',
    year: 'numeric',
    timeZone: 'UTC',
  });
}

const grouped = (v: number, digits: number): string =>
  v.toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits });

const signed = (v: number, digits: number): string => {
  const text = grouped(Math.abs(v), digits);
  return `${/[1-9]/.test(text) ? (v > 0 ? '+' : '\u2212') : ''}${text}`;
};

/**
 * `at(i)` is the i-th value, ascending. Only an index changes by percent: the percent change of
 * a percentage would mislead (percentage points instead), and a balance can be zero or negative
 * (a plain difference).
 */
export function readingAt(
  at: (i: number) => Point | null,
  index: number,
  { form, digits, every }: { form: SeriesForm; digits: number; every: Every },
): Reading | null {
  const now = at(index);
  if (!now) return null;
  const prev = at(index - 1);
  const delta = prev ? now.value - prev.value : 0;
  const plain = (from: number) =>
    `${signed(now.value - from, digits)}${form === 'percent' ? ' pp' : ''}`;
  const relative = (from: number) => `${signed((now.value / from - 1) * 100, 1)}%`;

  const day = new Date(now.time * 1000);
  const yearAgo = Date.UTC(day.getUTCFullYear() - 1, day.getUTCMonth(), 1) / 1000;
  let old: Point | null = null;
  for (let i = index - 1; i >= 0; i--) {
    const p = at(i);
    if (!p || p.time < yearAgo) break;
    if (p.time === yearAgo) old = p;
  }

  return {
    value: `${now.value < 0 ? '\u2212' : ''}${grouped(Math.abs(now.value), digits)}${form === 'percent' ? '%' : ''}`,
    period: periodLabel(now.time, every),
    change: prev
      ? {
          text:
            form === 'index' && prev.value
              ? `${plain(prev.value)} (${relative(prev.value)})`
              : plain(prev.value),
          dir: delta > 0 ? 1 : delta < 0 ? -1 : 0,
          since: periodLabel(prev.time, every),
        }
      : null,
    year: !old ? null : form === 'index' && old.value ? relative(old.value) : plain(old.value),
  };
}
