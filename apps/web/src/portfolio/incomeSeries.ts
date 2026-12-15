/** Bar series of the Income section, all gross (before withholding tax): received and forecast. */
import type { Forecast, IncomeBucket } from '@tickerglass/portfolio';
import type { IncomeBar } from './IncomeBars';

/** Past months shown, the current one included; the forecast adds the 12 after it. */
export const MONTH_BARS = 12;
export const YEAR_BARS = 10;

const pad2 = (n: number) => String(n).padStart(2, '0');
const keyOf = (y: number, m0: number): string => {
  const d = new Date(Date.UTC(y, m0, 1));
  return `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}`;
};

function monthFormat(locale: string, opts: Intl.DateTimeFormatOptions, key: string): string {
  const [y, m] = key.split('-').map(Number) as [number, number];
  try {
    return new Intl.DateTimeFormat([locale, 'en'], { ...opts, timeZone: 'UTC' }).format(
      new Date(Date.UTC(y, m - 1, 15)),
    );
  } catch {
    return key;
  }
}

/** "Mar 2026" in the UI language. `YYYY-MM` is read as a calendar month, not an instant. */
export const monthLabel = (locale: string, key: string): string =>
  monthFormat(locale, { month: 'short', year: 'numeric' }, key);

/**
 * One bar per month: the last `MONTH_BARS` months up to the current local month, then the
 * forecast months after it. The current month can carry both a received and a forecast part.
 * Axis: the year at each January, a short month at April, July and October.
 */
export function monthBars(
  received: readonly IncomeBucket[],
  fc: Forecast | null,
  now: number,
  locale: string,
): IncomeBar[] {
  const d = new Date(now);
  const nowKey = keyOf(d.getFullYear(), d.getMonth());
  const endKey = fc?.months.length ? fc.months[fc.months.length - 1]!.key : nowKey;
  const keys: string[] = [];
  for (let i = MONTH_BARS - 1; i >= 0; i--) keys.push(keyOf(d.getFullYear(), d.getMonth() - i));
  for (let i = 1; ; i++) {
    const k = keyOf(d.getFullYear(), d.getMonth() + i);
    if (k > endKey) break;
    keys.push(k);
  }
  const rec = new Map(received.map((b) => [b.key, b.gross]));
  const fcm = new Map((fc?.months ?? []).map((m) => [m.key, m.gross]));
  // Forecast months before the local calendar's current one (UTC ahead of local) still show.
  for (const k of fcm.keys()) if (!keys.includes(k)) keys.push(k);
  keys.sort();
  return keys.map((key) => {
    const m = Number(key.slice(5));
    const major = m === 1;
    const tick = major
      ? key.slice(0, 4)
      : m === 4 || m === 7 || m === 10
        ? monthFormat(locale, { month: 'short' }, key)
        : null;
    return {
      key,
      label: monthLabel(locale, key),
      received: rec.get(key) ?? 0,
      forecast: fcm.get(key) ?? 0,
      tick,
      major,
      current: key === nowKey,
    };
  });
}

/** One bar per calendar year (the last `YEAR_BARS`), forecast months added to their own year. */
export function yearBars(
  received: readonly IncomeBucket[],
  fc: Forecast | null,
  now: number,
): IncomeBar[] {
  const rec = new Map(received.map((b) => [b.key, b.gross]));
  const fcy = new Map<string, number>();
  for (const m of fc?.months ?? []) {
    const y = m.key.slice(0, 4);
    fcy.set(y, (fcy.get(y) ?? 0) + m.gross);
  }
  const years = [...new Set([...rec.keys(), ...fcy.keys()])].sort();
  if (!years.length) return [];
  const last = Number(years[years.length - 1]);
  const first = Math.max(Number(years[0]), last - YEAR_BARS + 1);
  const thisYear = String(new Date(now).getFullYear());
  const out: IncomeBar[] = [];
  for (let y = first; y <= last; y++) {
    const key = String(y);
    out.push({
      key,
      label: key,
      received: rec.get(key) ?? 0,
      forecast: fcy.get(key) ?? 0,
      tick: key,
      major: true,
      current: key === thisYear,
    });
  }
  return out;
}
