/** Pure helpers of the Options panel: chain rows, IV smile, formatting and the chart band label. */
import { fmtPrice, isNum } from '../sidebar/format';
import type { OptionContract, OptionsSummary } from './api';

export const DASH = '—';
const DAY_MS = 86_400_000;
/** Quotes below this implied volatility (fraction) are dead: no real market behind them. */
export const MIN_IV = 0.01;

/** One strike with the call and put listed at it. */
export interface ChainRow {
  strike: number;
  call: OptionContract | null;
  put: OptionContract | null;
}

/** Calls and puts joined by strike, lowest strike first; contracts without a strike are dropped. */
export function buildRows(
  calls: readonly OptionContract[],
  puts: readonly OptionContract[],
): ChainRow[] {
  const byStrike = new Map<number, ChainRow>();
  const at = (strike: number): ChainRow => {
    let row = byStrike.get(strike);
    if (!row) byStrike.set(strike, (row = { strike, call: null, put: null }));
    return row;
  };
  for (const c of calls) if (isNum(c.strike)) at(c.strike).call = c;
  for (const p of puts) if (isNum(p.strike)) at(p.strike).put = p;
  return [...byStrike.values()].sort((a, b) => a.strike - b.strike);
}

/** Index of the strike closest to `ref` (the lower one on a tie); -1 without strikes or a reference. */
export function nearestStrikeIndex(strikes: readonly number[], ref: number | null): number {
  if (!isNum(ref) || strikes.length === 0) return -1;
  let best = 0;
  for (let i = 1; i < strikes.length; i++)
    if (Math.abs(strikes[i]! - ref) < Math.abs(strikes[best]! - ref)) best = i;
  return best;
}

/**
 * Where the spot divider goes: before the first row whose strike is above `spot`
 * (`rows.length` when every strike is below it); -1 without a spot or rows.
 */
export function spotDividerIndex(rows: readonly ChainRow[], spot: number | null): number {
  if (!isNum(spot) || rows.length === 0) return -1;
  const i = rows.findIndex((r) => r.strike > spot);
  return i === -1 ? rows.length : i;
}

/** Rows kept for a side filter: only the strikes that list that side. */
export function rowsOfSide(rows: readonly ChainRow[], side: 'both' | 'calls' | 'puts'): ChainRow[] {
  if (side === 'calls') return rows.filter((r) => r.call);
  if (side === 'puts') return rows.filter((r) => r.put);
  return [...rows];
}

export interface SmilePoint {
  strike: number;
  /** Percent (25 is 25%). */
  iv: number;
}

/** IV (percent) by strike of the contracts that have a live quote (IV of at least 1%), by strike. */
export function smileSeries(contracts: readonly OptionContract[]): SmilePoint[] {
  const out: SmilePoint[] = [];
  for (const c of contracts)
    if (isNum(c.strike) && isNum(c.iv) && c.iv >= MIN_IV)
      out.push({ strike: c.strike, iv: c.iv * 100 });
  return out.sort((a, b) => a.strike - b.strike);
}

export interface SmileStats {
  min: SmilePoint;
  max: SmilePoint;
  /** The point nearest `ref` over both sides, if any. */
  atm: SmilePoint | null;
}

/** Lowest, highest and at-the-money points over every series; null when none has a point. */
export function smileStats(
  series: readonly (readonly SmilePoint[])[],
  ref: number | null,
): SmileStats | null {
  const all = series.flat();
  if (all.length === 0) return null;
  let min = all[0]!;
  let max = all[0]!;
  for (const p of all) {
    if (p.iv < min.iv) min = p;
    if (p.iv > max.iv) max = p;
  }
  const i = nearestStrikeIndex(
    all.map((p) => p.strike),
    ref,
  );
  return { min, max, atm: i === -1 ? null : all[i]! };
}

/** 0.253 -> "25.3%". */
export const fmtIv = (iv: number | null | undefined): string =>
  isNum(iv) ? `${fmtPrice(iv * 100, 1)}%` : DASH;

/** 4.23 (percent) -> "4.2%". */
export const fmtPct = (v: number | null | undefined): string =>
  isNum(v) ? `${fmtPrice(v, 1)}%` : DASH;

/** Price-like quote: two decimals, a dash for a missing one. */
export const fmtQuote = (v: number | null | undefined): string => fmtPrice(v, 2);

/** Strike: up to 2 decimals, no trailing zeros ("150", "152.5"). */
export const fmtStrike = (v: number): string => String(Number(v.toFixed(2)));

/** Volume and open interest: whole numbers with grouping. */
export const fmtCount = (v: number | null | undefined): string =>
  isNum(v) ? new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 }).format(v) : DASH;

/** Put/call ratio: two decimals. */
export const fmtRatio = (v: number | null | undefined): string => fmtPrice(v, 2);

/** Whole days from the start of `now`'s UTC day to the ISO date `iso` (negative once passed). */
export function daysUntil(iso: string, now: number = Date.now()): number | null {
  const t = Date.parse(`${iso}T00:00:00Z`);
  if (!Number.isFinite(t)) return null;
  return Math.round((t - Math.floor(now / DAY_MS) * DAY_MS) / DAY_MS);
}

const dateFmt = new Intl.DateTimeFormat('en-US', {
  month: 'short',
  day: 'numeric',
  timeZone: 'UTC',
});
const dateYearFmt = new Intl.DateTimeFormat('en-US', {
  month: 'short',
  day: 'numeric',
  year: 'numeric',
  timeZone: 'UTC',
});

/** "Dec 19" for an ISO date; with `year`, "Dec 19, 2026". An unparsable date is returned as is. */
export function fmtExpiry(iso: string, year = false): string {
  const t = Date.parse(`${iso}T00:00:00Z`);
  if (!Number.isFinite(t)) return iso;
  return (year ? dateYearFmt : dateFmt).format(t);
}

/** Select text of one expiry: "Dec 19, 2026 · 18d". */
export function expiryOption(iso: string, now: number = Date.now()): string {
  const d = daysUntil(iso, now);
  return d === null ? fmtExpiry(iso, true) : `${fmtExpiry(iso, true)} · ${d}d`;
}

/** Chart band label: "±4.2% to Dec 19". */
export function expectedMoveLabel(pct: number, expiry: string): string {
  return `±${fmtPrice(Math.abs(pct), 1)}% to ${fmtExpiry(expiry)}`;
}

/** "±6.12" (price units) of the summary, a dash without one. */
export const fmtMove = (v: number | null | undefined): string =>
  isNum(v) ? `±${fmtPrice(Math.abs(v), 2)}` : DASH;

/** "94.10 – 105.90", a dash unless both ends are known. */
export function fmtRange(s: Pick<OptionsSummary, 'lower' | 'upper'>): string {
  return isNum(s.lower) && isNum(s.upper)
    ? `${fmtPrice(s.lower, 2)} – ${fmtPrice(s.upper, 2)}`
    : DASH;
}
