import { barDay } from './fxHistory';
import type { DailyClose } from './types';

/** Fewer paired daily returns than this give no statistic (too noisy to mean anything). */
export const MIN_RETURNS = 20;

const DAY_S = 86_400;
const YEAR_S = 365.25 * DAY_S;

/** A point of a cumulative-return series: percent since an arbitrary base. */
export interface CumPoint {
  /** Unix seconds. */
  t: number;
  /** Cumulative portfolio return, percent. */
  twr: number;
  /** Cumulative benchmark return, percent. */
  benchmark?: number;
}

export interface RiskStats {
  /** Annualised standard deviation of the periodic returns, percent. */
  volatilityPct: number | null;
  /** cov(portfolio, benchmark) / var(benchmark) on paired periods; null without a benchmark. */
  beta: number | null;
  sharpe: number | null;
  sortino: number | null;
  /** Periodic returns used (portfolio). */
  returns: number;
  /** Periods per year implied by the series (about 252 trading days, 365 calendar days). */
  periodsPerYear: number;
}

interface Ret {
  t: number;
  p: number;
  b?: number;
}

/**
 * Growth-factor ratios of consecutive points (the TWR and benchmark values of a point share its
 * day, so portfolio and benchmark returns already span the same dates): (1 + c1/100) / (1 + c0/100) - 1. */
export function periodicReturns(points: readonly CumPoint[]): Ret[] {
  const out: Ret[] = [];
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1]!;
    const b = points[i]!;
    if (!(b.t > a.t)) continue;
    const g0 = 1 + a.twr / 100;
    const g1 = 1 + b.twr / 100;
    if (!(g0 > 0) || !(g1 > 0) || !Number.isFinite(g0) || !Number.isFinite(g1)) continue;
    const r: Ret = { t: b.t, p: g1 / g0 - 1 };
    if (a.benchmark !== undefined && b.benchmark !== undefined) {
      const h0 = 1 + a.benchmark / 100;
      const h1 = 1 + b.benchmark / 100;
      if (h0 > 0 && h1 > 0 && Number.isFinite(h0) && Number.isFinite(h1)) r.b = h1 / h0 - 1;
    }
    out.push(r);
  }
  return out;
}

const mean = (xs: readonly number[]): number => xs.reduce((s, x) => s + x, 0) / xs.length;

/** Sample variance (n - 1). */
function variance(xs: readonly number[]): number {
  const m = mean(xs);
  return xs.reduce((s, x) => s + (x - m) * (x - m), 0) / (xs.length - 1);
}

/** Pearson correlation; null for under 2 pairs or a constant side. */
export function pearson(xs: readonly number[], ys: readonly number[]): number | null {
  const n = Math.min(xs.length, ys.length);
  if (n < 2) return null;
  const mx = mean(xs.slice(0, n));
  const my = mean(ys.slice(0, n));
  let sxy = 0;
  let sxx = 0;
  let syy = 0;
  for (let i = 0; i < n; i++) {
    const dx = xs[i]! - mx;
    const dy = ys[i]! - my;
    sxy += dx * dy;
    sxx += dx * dx;
    syy += dy * dy;
  }
  // A constant series has no direction; tolerate float noise around zero.
  if (sxx <= 1e-24 || syy <= 1e-24) return null;
  return Math.max(-1, Math.min(1, sxy / Math.sqrt(sxx * syy)));
}

/** Observed periods per year: returns / years spanned by the points (252-ish or 365-ish). */
export function periodsPerYear(times: readonly number[]): number {
  if (times.length < 2) return 0;
  const span = times[times.length - 1]! - times[0]!;
  return span > 0 ? ((times.length - 1) * YEAR_S) / span : 0;
}

const NONE: RiskStats = {
  volatilityPct: null,
  beta: null,
  sharpe: null,
  sortino: null,
  returns: 0,
  periodsPerYear: 0,
};

/**
 * Risk statistics of a cumulative TWR series. `riskFreePct` is the annual risk-free rate in
 * percent, spread evenly over the periods. Sharpe and Sortino are annualised by sqrt(periods);
 * Sortino's downside deviation takes below-rf shortfalls over all periods. Beta needs a
 * benchmark on at least `MIN_RETURNS` paired days. Anything with too few returns, or no
 * dispersion, is null.
 */
export function riskStats(points: readonly CumPoint[], riskFreePct = 0): RiskStats {
  const rets = periodicReturns(points);
  const ppy = periodsPerYear(points.map((p) => p.t));
  if (rets.length < MIN_RETURNS || !(ppy > 0)) return { ...NONE, returns: rets.length };
  const p = rets.map((r) => r.p);
  const sd = Math.sqrt(variance(p));
  const rf = (Number.isFinite(riskFreePct) ? riskFreePct : 0) / 100 / ppy;
  const excess = mean(p) - rf;
  const root = Math.sqrt(ppy);
  const hasSd = sd > 1e-12;
  const down = Math.sqrt(mean(p.map((x) => Math.min(0, x - rf) ** 2)));

  const paired = rets.filter((r): r is Ret & { b: number } => r.b !== undefined);
  let beta: number | null = null;
  if (paired.length >= MIN_RETURNS) {
    const pp = paired.map((r) => r.p);
    const bb = paired.map((r) => r.b);
    const vb = variance(bb);
    if (vb > 1e-24) {
      const mp = mean(pp);
      const mb = mean(bb);
      let cov = 0;
      for (let i = 0; i < pp.length; i++) cov += (pp[i]! - mp) * (bb[i]! - mb);
      beta = cov / (pp.length - 1) / vb;
    }
  }
  return {
    volatilityPct: hasSd ? sd * root * 100 : null,
    beta,
    sharpe: hasSd ? (excess / sd) * root : null,
    sortino: down > 1e-12 ? (excess / down) * root : null,
    returns: rets.length,
    periodsPerYear: ppy,
  };
}

/** Unix seconds `months` calendar months before `last`; the day clamps (31 Mar - 1M = 28/29 Feb). */
export function monthsBefore(last: number, months: number): number {
  const d = new Date(last * 1000);
  const month = d.getUTCMonth() - months;
  const daysInTarget = new Date(Date.UTC(d.getUTCFullYear(), month + 1, 0)).getUTCDate();
  return Date.UTC(d.getUTCFullYear(), month, Math.min(d.getUTCDate(), daysInTarget)) / 1000;
}

/** Closes from `since` on, plus the last close before it so the first day has a return. */
export function closesSince(closes: readonly DailyClose[], since: number): DailyClose[] {
  let i = closes.findIndex((c) => c.t >= since);
  if (i < 0) return [];
  if (i > 0) i--;
  return closes.slice(i);
}

/** Closes by trading day (the package's bar-day convention), ascending; last close of a day wins. */
function byDay(closes: readonly DailyClose[]): { days: number[]; c: Map<number, number> } {
  const c = new Map<number, number>();
  for (const b of closes) if (b.c > 0 && Number.isFinite(b.t)) c.set(barDay(b.t), b.c);
  return { days: [...c.keys()].sort((x, y) => x - y), c };
}

/**
 * Returns of two series between consecutive days they both have a close on, so a Friday-to-Monday
 * move of an equity pairs with the same Friday-to-Monday move of a 7-day crypto series.
 */
function pairedReturns(
  a: ReturnType<typeof byDay>,
  b: ReturnType<typeof byDay>,
): { xs: number[]; ys: number[] } {
  const xs: number[] = [];
  const ys: number[] = [];
  let prev: number | null = null;
  for (const d of a.days) {
    if (!b.c.has(d)) continue;
    if (prev !== null) {
      xs.push(a.c.get(d)! / a.c.get(prev)! - 1);
      ys.push(b.c.get(d)! / b.c.get(prev)! - 1);
    }
    prev = d;
  }
  return { xs, ys };
}

export interface CorrelationResult {
  symbols: string[];
  /** Row/column in `symbols` order; the diagonal is 1 and null marks too little overlap. */
  matrix: (number | null)[][];
  /** Mean of the off-diagonal pairs that have a value. */
  average: number | null;
}

/**
 * Pearson correlation of daily returns for every pair of `symbols`, each pair on the days both
 * have a return (at least `MIN_RETURNS`). A symbol with no series gets null against everything.
 */
export function correlationMatrix(
  symbols: readonly string[],
  closes: Readonly<Record<string, readonly DailyClose[] | undefined>>,
): CorrelationResult {
  const series = symbols.map((s) => byDay(closes[s] ?? []));
  const n = symbols.length;
  const matrix: (number | null)[][] = Array.from({ length: n }, () =>
    Array.from({ length: n }, () => null),
  );
  const vals: number[] = [];
  for (let i = 0; i < n; i++) {
    matrix[i]![i] = series[i]!.days.length > MIN_RETURNS ? 1 : null;
    for (let j = i + 1; j < n; j++) {
      const { xs, ys } = pairedReturns(series[i]!, series[j]!);
      const c = xs.length >= MIN_RETURNS ? pearson(xs, ys) : null;
      matrix[i]![j] = c;
      matrix[j]![i] = c;
      if (c !== null) vals.push(c);
    }
  }
  return { symbols: [...symbols], matrix, average: vals.length ? mean(vals) : null };
}
