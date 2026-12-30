/**
 * Pure helpers of the Fundamentals view's Valuation tab: each multiple at the end of every
 * fiscal period (price from daily bars, figures from the statements) and today. Built on the
 * same statement lines, TTM and split handling as the Ask AI `get_fundamentals` tool.
 */
import { financialMath as fm } from '@tickerglass/indicators';
import {
  closeAt,
  last,
  mixedCurrencies,
  ratio,
  ttm,
  type BarColumns,
  type Lines,
  type Series,
} from '../ai/fundamentals';
import type { FundamentalsInfo } from '../api/types';
import { isNum } from '../sidebar/format';
import { DASH } from './statements';

export const METRICS = ['pe', 'ps', 'pb', 'evEbitda', 'fcfYield'] as const;
export type Metric = (typeof METRICS)[number];

/** Periods shown per basis (quarters are noisier, so more of them). */
export const VALUATION_PERIODS = { annual: 5, quarterly: 8 } as const;

export type Multiples = Record<Metric, number | null>;

export interface ValuationRow {
  /** Period end, unix seconds. */
  t: number;
  /** Close at (or before) the period end; null when the bars do not reach it. */
  price: number | null;
  values: Multiples;
}

const fin = (v: number): number | null => (Number.isFinite(v) ? v : null);
const positive = (v: number): number => (v > 0 ? v : NaN);
const at = (s: Series | null, t: number): number => (s ? fm.valueAtPeriod(s, t) : NaN);

const NONE: Multiples = { pe: null, ps: null, pb: null, evEbitda: null, fcfYield: null };

/** The five multiples from a price, share count and TTM / balance figures (NaN-safe). */
function multiples(p: {
  price: number;
  marketCap: number;
  eps: number;
  revenue: number;
  equity: number;
  debt: number;
  cash: number;
  ebitda: number;
  fcf: number;
}): Multiples {
  const ev = p.marketCap + p.debt - p.cash;
  return {
    pe: fin(p.price / positive(p.eps)),
    ps: fin(p.marketCap / positive(p.revenue)),
    pb: fin(p.marketCap / positive(p.equity)),
    evEbitda: fin(ev / positive(p.ebitda)),
    fcfYield: fin(ratio(p.fcf, p.marketCap) * 100),
  };
}

/**
 * The multiples at each of the last `count` fiscal periods, oldest first. Quarterly figures are
 * trailing twelve months (periods before four quarters are known are skipped). Priced at the
 * close on the period's end date; periods the bars do not cover have null values, as has every
 * period when `mixed` (statements in another currency than the price).
 */
export function valuationByPeriod(
  lines: Lines,
  bars: BarColumns,
  count: number,
  mixed = false,
): ValuationRow[] {
  const b = lines.basis;
  const tRev = ttm(lines.revenue, b);
  const tEps = ttm(lines.eps, b);
  const tFcf = ttm(lines.fcf, b);
  const tEbitda = ttm(lines.ebitda, b);
  const anchor = tRev ?? tEps ?? ttm(lines.netIncome, b) ?? tFcf;
  if (!anchor) return [];
  return anchor.periods.slice(-count).map((t) => {
    const price = closeAt(bars, t);
    const marketCap = price * at(lines.shares, t);
    return {
      t,
      price: fin(price),
      values: mixed
        ? { ...NONE }
        : multiples({
            price,
            marketCap,
            eps: at(tEps, t),
            revenue: at(tRev, t),
            equity: at(lines.equity, t),
            debt: at(lines.debt, t),
            cash: at(lines.cash, t),
            ebitda: at(tEbitda, t),
            fcf: at(tFcf, t),
          }),
    };
  });
}

/**
 * The multiples today at `price`: on trailing twelve months when four quarters are known, else
 * the latest fiscal year. Market cap and trailing P/E are the provider's when it gives them; with
 * mixed currencies its trailing P/E is all there is.
 */
export function currentMultiples(
  quarterly: Lines | null,
  annual: Lines | null,
  info: Pick<FundamentalsInfo, 'marketCap' | 'trailingPE' | 'currency' | 'financialCurrency'>,
  price: number,
): Multiples | null {
  const base =
    quarterly && last(ttm(quarterly.revenue ?? quarterly.netIncome, 'Quarterly'))
      ? quarterly
      : annual;
  const tail = (s: Series | null) => last(s)?.v ?? NaN;
  const lastTtm = (s: Series | null) => (base ? tail(ttm(s, base.basis)) : NaN);
  if (!base) return null;
  const providerPe = isNum(info.trailingPE) && info.trailingPE > 0 ? info.trailingPE : null;
  if (mixedCurrencies(info)) return { ...NONE, pe: providerPe };
  const sharesNow = tail(base.shares);
  const marketCap =
    isNum(info.marketCap) && info.marketCap > 0 ? info.marketCap : price * sharesNow;
  const m = multiples({
    price,
    marketCap,
    eps: lastTtm(base.eps),
    revenue: lastTtm(base.revenue),
    equity: tail(base.equity),
    debt: tail(base.debt),
    cash: tail(base.cash),
    ebitda: lastTtm(base.ebitda),
    fcf: lastTtm(base.fcf),
  });
  // The provider's trailing P/E wins over price / TTM EPS (same definition, its own price).
  return providerPe === null ? m : { ...m, pe: providerPe };
}

export interface Spread {
  min: number;
  median: number;
  max: number;
  /** Periods with a value. */
  n: number;
}

/** min / median / max of the finite values; null when there are none. */
export function spreadOf(values: readonly (number | null)[]): Spread | null {
  const v = values.filter(isNum).sort((a, b) => a - b);
  if (v.length === 0) return null;
  const mid = v.length >> 1;
  const median = v.length % 2 ? v[mid]! : (v[mid - 1]! + v[mid]!) / 2;
  return { min: v[0]!, median, max: v[v.length - 1]!, n: v.length };
}

/**
 * Daily bars to request so closes reach back to `oldest` (unix seconds): calendar days back
 * scaled to trading days with slack, rounded up to 100 (so the request stays put from day to
 * day), within [100, max].
 */
export function barsNeeded(oldest: number, nowSec: number, max = 6000): number {
  const days = Math.max(0, (nowSec - oldest) / 86_400);
  return Math.max(100, Math.min(max, Math.ceil((days * 0.72 + 30) / 100) * 100));
}

/** Columnar view of ascending daily closes for `closeAt`. */
export function closesToColumns(closes: readonly { t: number; c: number }[]): BarColumns {
  return {
    length: closes.length,
    time: closes.map((x) => x.t),
    close: closes.map((x) => x.c),
  };
}

/** "28.4x" (no decimals from 100), yield as "3.2%"; null as an em dash. */
export function fmtMetric(metric: Metric, v: number | null | undefined): string {
  if (!isNum(v)) return DASH;
  if (metric === 'fcfYield') return `${v.toFixed(1)}%`;
  return `${v.toFixed(Math.abs(v) >= 100 ? 0 : 1)}x`;
}

/**
 * How today's multiple sits against the median of its own past; null with fewer than three
 * periods, or at the median. A yield reads the other way round: more of it is cheaper.
 */
export function verdictOf(
  metric: Metric,
  current: number | null | undefined,
  spread: Spread | null,
): 'dearer' | 'cheaper' | null {
  if (!isNum(current) || !spread || spread.n < 3 || current === spread.median) return null;
  return current > spread.median === (metric !== 'fcfYield') ? 'dearer' : 'cheaper';
}
