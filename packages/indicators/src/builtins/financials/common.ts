// Shared machinery of the Financials built-ins: reading the chart symbol's
// financial statements out of `env.fundamentals` (see IndicatorDefinition.
// usesFundamentals) and turning per-period line items into chart series.
import type { FundamentalsData, SplitData, StatementData, StatementsByPeriod } from '../../types';

/** Statement period basis chosen by the `period` input of every Financials built-in. */
export type PeriodBasis = 'Quarterly' | 'Annual';

export type StatementKind = 'income' | 'balance' | 'cashflow';

/**
 * Line-item label aliases. Providers rename rows between versions and sources
 * ("Total Revenue" vs "Revenues"); the first present alias wins.
 */
export const ROW = {
  revenue: ['Total Revenue', 'Revenues', 'Operating Revenue'],
  grossProfit: ['Gross Profit'],
  operatingIncome: ['Operating Income'],
  netIncome: ['Net Income', 'Net Income Common Stockholders'],
  dilutedEps: ['Diluted EPS'],
  dilutedShares: ['Diluted Average Shares', 'Weighted Average Shs Out Dil'],
  shares: ['Ordinary Shares Number', 'Share Issued'],
  totalAssets: ['Total Assets'],
  currentAssets: ['Current Assets', 'Total Current Assets'],
  cash: ['Cash And Cash Equivalents'],
  currentLiabilities: ['Current Liabilities', 'Total Current Liabilities'],
  totalDebt: ['Total Debt'],
  equity: ['Stockholders Equity', 'Total Stockholder Equity'],
  ocf: ['Operating Cash Flow', 'Total Cash From Operating Activities'],
  capex: ['Capital Expenditure', 'Capital Expenditures'],
  fcf: ['Free Cash Flow'],
} as const;

/**
 * Days after a fiscal period ends that its statements are assumed public when
 * the provider reports no filing date: 10-Q deadline of 40-45 days, 10-K of
 * 60-90 days.
 */
export const FILING_LAG_DAYS: Readonly<Record<PeriodBasis, number>> = {
  Quarterly: 45,
  Annual: 90,
};

const DAY_S = 86_400;

/**
 * One line item as period ends (unix seconds, ascending) and a value per
 * period. `available` (same length, non-decreasing) is when each period's
 * numbers became public; `valueAt` shows a period only from then on. Omitted:
 * a period is available from its end.
 */
export interface Series {
  readonly periods: readonly number[];
  readonly values: readonly number[];
  readonly available?: readonly number[];
}

/**
 * Per-period availability of `stmt` in its own order: the provider's
 * `availableAt`, else the period end plus the filing lag of `basis`.
 */
function availability(stmt: StatementData, basis: PeriodBasis): number[] {
  const lag = FILING_LAG_DAYS[basis] * DAY_S;
  return stmt.periods.map((p, k) => {
    const at = stmt.availableAt?.[k];
    return typeof at === 'number' && Number.isFinite(at) ? at : p + lag;
  });
}

function ascending(stmt: StatementData, row: readonly number[], basis: PeriodBasis): Series {
  const available = availability(stmt, basis);
  let sorted = true;
  for (let k = 1; k < stmt.periods.length; k++)
    if (stmt.periods[k]! < stmt.periods[k - 1]!) {
      sorted = false;
      break;
    }
  const order = sorted
    ? null
    : stmt.periods.map((p, k) => [p, k] as const).sort((a, b) => a[0] - b[0]);
  const periods = order ? order.map(([p]) => p) : stmt.periods;
  const values = order ? order.map(([, k]) => row[k]!) : row;
  const raw = order ? order.map(([, k]) => available[k]!) : available;
  // A period is never public before an earlier one (restated or odd filing
  // dates): availability is a running maximum, so `valueAt` can bisect it.
  let max = -Infinity;
  return { periods, values, available: raw.map((a) => (max = Math.max(max, a))) };
}

/**
 * The first row of `stmt` matching an `aliases` entry, periods ascending, or
 * null when the statement or the row is missing. `basis` picks the filing lag
 * of periods the provider gives no `availableAt` for.
 */
export function series(
  stmt: StatementData | undefined,
  aliases: readonly string[],
  basis: PeriodBasis,
): Series | null {
  if (!stmt || !stmt.periods.length) return null;
  for (const name of aliases) {
    const row = stmt.rows[name];
    if (row && row.length === stmt.periods.length) return ascending(stmt, row, basis);
  }
  return null;
}

/** Error for a symbol that reports no data of this basis and kind. */
export function missingData(basis: PeriodBasis, what: string): Error {
  return new Error(`No ${basis.toLowerCase()} ${what} data for this symbol`);
}

/** All three statements of one basis, or null when the host loaded none. */
export function statementsOf(
  fund: FundamentalsData | undefined,
  basis: PeriodBasis,
): Pick<StatementsByPeriod, StatementKind> | null {
  if (!fund) return null;
  return basis === 'Quarterly' ? (fund.quarterly ?? null) : (fund.annual ?? null);
}

/** For price multiples: throws when the statements are in another currency than the price. */
export function requireSameCurrency(fund: FundamentalsData | undefined): void {
  const m = fund?.mixedCurrencies;
  if (m)
    throw new Error(
      `Statements are in ${m.statements}, the price is in ${m.price}: they cannot be compared`,
    );
}

/** One line item of one statement; throws `missingData` when absent. */
export function requireSeries(
  fund: FundamentalsData | undefined,
  basis: PeriodBasis,
  kind: StatementKind,
  aliases: readonly string[],
  what: string,
): Series {
  const stmt = statementsOf(fund, basis)?.[kind];
  return series(stmt, aliases, basis) ?? throwMissing(basis, what);
}

function throwMissing(basis: PeriodBasis, what: string): never {
  throw missingData(basis, what);
}

/** Index of the last entry of ascending `xs` that is <= `t`, or -1. */
function lastAtOrBefore(xs: readonly number[], t: number): number {
  let lo = 0;
  let hi = xs.length - 1;
  let r = -1;
  while (lo <= hi) {
    const m = (lo + hi) >> 1;
    if (xs[m]! <= t) {
      r = m;
      lo = m + 1;
    } else hi = m - 1;
  }
  return r;
}

/**
 * Value of the last period public at `t` (NaN before the first): a period is
 * visible from its `available` time (filing date, or period end plus the
 * filing lag), not from the fiscal period end, so bars never see numbers
 * before they were released.
 */
export function valueAt(s: Series, t: number): number {
  const r = lastAtOrBefore(s.available ?? s.periods, t);
  return r < 0 ? NaN : s.values[r]!;
}

/**
 * Value of the last period that ended at or before `p`, regardless of when it
 * was filed. For aligning line items of the same period (a ratio's
 * denominator), never for reading values at a bar's time.
 */
export function valueAtPeriod(s: Series, p: number): number {
  const r = lastAtOrBefore(s.periods, p);
  return r < 0 ? NaN : s.values[r]!;
}

/** Availability of the period of `s` that `valueAtPeriod(s, p)` reads (-Infinity if none). */
function availableAtPeriod(s: Series, p: number): number {
  const r = lastAtOrBefore(s.periods, p);
  return r < 0 ? -Infinity : (s.available ?? s.periods)[r]!;
}

/**
 * Trailing twelve months of a quarterly series: the sum of each period and the
 * three before it (NaN until four quarters are known). Annual series pass
 * through unchanged.
 */
export function trailingTwelveMonths(s: Series, basis: PeriodBasis): Series {
  if (basis === 'Annual') return s;
  const periods = s.periods.slice(3);
  const available = s.available?.slice(3);
  const values = s.values.slice(3).map((_, k) => {
    let sum = 0;
    for (let j = k; j < k + 4; j++) {
      const v = s.values[j]!;
      if (!Number.isFinite(v)) return NaN;
      sum += v;
    }
    return sum;
  });
  return available ? { periods, values, available } : { periods, values };
}

/**
 * Growth of `s` per period in percent over the previous year (4 quarters back,
 * or the previous year on the annual basis). NaN while either side is missing
 * or the base is zero.
 */
export function yearOverYear(s: Series, basis: PeriodBasis): Series {
  const lag = basis === 'Quarterly' ? 4 : 1;
  const periods = s.periods.slice(lag);
  const available = s.available?.slice(lag);
  const values = s.values.slice(lag).map((v, k) => {
    const base = s.values[k]!;
    if (!Number.isFinite(v) || !Number.isFinite(base) || base === 0) return NaN;
    return ((v - base) / Math.abs(base)) * 100;
  });
  return available ? { periods, values, available } : { periods, values };
}

/**
 * `s` divided by `other` read at `s`'s period ends (statements of different
 * kinds may label period ends a few days apart). NaN where either is missing
 * or the denominator is zero.
 */
export function divideBy(s: Series, other: Series): Series {
  const values = s.periods.map((p, k) => {
    const d = valueAtPeriod(other, p);
    const v = s.values[k]!;
    if (!Number.isFinite(v) || !Number.isFinite(d) || d === 0) return NaN;
    return v / d;
  });
  if (!s.available && !other.available) return { periods: s.periods, values };
  // The ratio is public once both of its parts are.
  let max = -Infinity;
  const available = s.periods.map(
    (p, k) => (max = Math.max(max, (s.available ?? s.periods)[k]!, availableAtPeriod(other, p))),
  );
  return { periods: s.periods, values, available };
}

/**
 * Puts per-share figures on the split-adjusted basis of the bars. Statements
 * report EPS and share counts as filed, so a period that ended before a split
 * is scaled by that split's ratio, unless the provider already restated it: a
 * period counts as restated when its share count (`shares`, read at its end)
 * is closer, in log terms, to the first count reported after the split than to
 * that count divided by the ratio. Periods without a count follow the nearest
 * earlier one; with no count after the split (or none at all) they are scaled.
 * `kind`: 'count' multiplies (share counts), 'perShare' divides (EPS).
 */
export function splitAdjusted(
  s: Series,
  shares: Series | null,
  splits: readonly SplitData[] | undefined,
  kind: 'count' | 'perShare',
): Series {
  if (!splits?.length) return s;
  const factors = s.periods.map(() => 1);
  for (const split of splits) {
    if (!Number.isFinite(split.ratio) || split.ratio <= 0 || split.ratio === 1) continue;
    let after = NaN;
    if (shares)
      for (let k = 0; k < shares.periods.length; k++) {
        const v = shares.values[k]!;
        if (shares.periods[k]! >= split.t && Number.isFinite(v) && v > 0) {
          after = v;
          break;
        }
      }
    let restated = false;
    for (let k = 0; k < s.periods.length && s.periods[k]! < split.t; k++) {
      const v = shares ? valueAtPeriod(shares, s.periods[k]!) : NaN;
      if (Number.isFinite(after) && Number.isFinite(v) && v > 0)
        restated = Math.abs(Math.log(after / v)) < Math.abs(Math.log(after / split.ratio / v));
      if (!restated) factors[k] = factors[k]! * split.ratio;
    }
  }
  const values = s.values.map((v, k) => (kind === 'count' ? v * factors[k]! : v / factors[k]!));
  return { ...s, values };
}

/**
 * Diluted earnings per share on the bars' split-adjusted basis: the reported row, else net income
 * over diluted shares, else over the balance sheet's share count (some provider answers leave the
 * per-share rows out). Throws `missingData` when none of them is there.
 */
export function earningsPerShare(fund: FundamentalsData | undefined, basis: PeriodBasis): Series {
  const stmts = statementsOf(fund, basis);
  const netIncome = requireSeries(fund, basis, 'income', ROW.netIncome, 'net income');
  const reported = series(stmts?.income, ROW.dilutedEps, basis);
  const raw =
    series(stmts?.income, ROW.dilutedShares, basis) ?? series(stmts?.balance, ROW.shares, basis);
  if (reported) return splitAdjusted(reported, raw, fund?.splits, 'perShare');
  if (!raw) throwMissing(basis, 'diluted EPS');
  return divideBy(netIncome, splitAdjusted(raw, raw, fund?.splits, 'count'));
}

/** `s * k` per period (for percent-of-revenue style series). */
export function scaled(s: Series, k: number): Series {
  return { ...s, values: s.values.map((v) => v * k) };
}

/** Period-basis input shared by every Financials built-in. */
export const PERIOD_INPUT = {
  kind: 'enum',
  label: 'Period',
  options: ['Quarterly', 'Annual'] as const,
  default: 'Quarterly',
} as const;
