/**
 * Dividend income: what was received (from the ledger's flows, converted at the rate of the day
 * they were paid), and a forward 12-month estimate from the ex-dividend calendar. Pure, no DOM.
 *
 * Calendar choices: received dividends are bucketed by the viewer's LOCAL month and year, like the
 * Activity tab's month groups (a transaction dated 1 Jan 00:30 local belongs to January even when
 * its UTC instant is still December). Forecast ex-dates are provider day stamps (see `barDay`),
 * so their projected month is the UTC month of that day.
 */
import { barDay } from './fxHistory';
import type { HistoricalFx } from './fxHistory';
import type { LedgerFlow } from './ledger';

const DAY_MS = 86_400_000;
const YEAR_DAYS = 365;

/** Base units per 1 unit of `ccy` at `time`; null/undefined when unknown. */
export type RateAt = (ccy: string, time: string) => number | null | undefined;

/**
 * A `RateAt` with the same precedence as valuation: 1 for the base, else the historical rate of
 * the day, else today's rate (`live`), else unknown.
 */
export function rateResolver(
  base: string,
  historical: HistoricalFx | undefined,
  live: (ccy: string) => number | null | undefined,
): RateAt {
  return (ccy, time) => {
    if (ccy === base) return 1;
    const h = historical?.(ccy, time);
    if (typeof h === 'number' && Number.isFinite(h) && h > 0) return h;
    const l = live(ccy);
    return typeof l === 'number' && Number.isFinite(l) && l > 0 ? l : null;
  };
}

/**
 * Dividends in a foreign currency whose payment day has no historical rate, so they are converted
 * at today's rate (what `rateResolver` falls back to). Zero when no history lookup is given (it
 * has not loaded, or nothing is foreign): valuation does not flag those either.
 */
export function liveFallbackCount(
  flows: readonly LedgerFlow[],
  base: string,
  historical: HistoricalFx | undefined,
  live: (ccy: string) => number | null | undefined,
): number {
  if (!historical) return 0;
  let n = 0;
  for (const f of flows) {
    if (f.kind !== 'dividend' || f.currency === base) continue;
    if (usable(historical(f.currency, f.time))) continue;
    if (usable(live(f.currency))) n++;
  }
  return n;
}

const usable = (r: number | null | undefined): r is number =>
  typeof r === 'number' && Number.isFinite(r) && r > 0;

export interface IncomeAmounts {
  /** Before withholding. */
  gross: number;
  /** After withholding (what reached the account). */
  net: number;
  withholding: number;
}

export interface IncomeBucket extends IncomeAmounts {
  /** `YYYY-MM` or `YYYY`, local time. */
  key: string;
}

const zero = (): IncomeAmounts => ({ gross: 0, net: 0, withholding: 0 });

function add(into: IncomeAmounts, net: number, withholding: number, rate: number): void {
  into.net += net * rate;
  into.withholding += withholding * rate;
  into.gross += (net + withholding) * rate;
}

const dividendsOnly = (flows: readonly LedgerFlow[]): LedgerFlow[] =>
  flows.filter((f) => f.kind === 'dividend');

const pad2 = (n: number): string => String(n).padStart(2, '0');

export interface Received {
  /** Ascending by key, only periods with a dividend. */
  months: IncomeBucket[];
  years: IncomeBucket[];
  /** Dividends left out because no exchange rate to the base was known. */
  missingFx: number;
}

/** Dividends received per local month and year, in the base currency. */
export function receivedByPeriod(flows: readonly LedgerFlow[], rateAt: RateAt): Received {
  const months = new Map<string, IncomeAmounts>();
  const years = new Map<string, IncomeAmounts>();
  let missingFx = 0;
  for (const f of dividendsOnly(flows)) {
    const d = new Date(f.time);
    if (Number.isNaN(d.getTime())) continue;
    const rate = rateAt(f.currency, f.time);
    if (!usable(rate)) {
      missingFx++;
      continue;
    }
    const y = String(d.getFullYear());
    add(
      months.get(`${y}-${pad2(d.getMonth() + 1)}`) ??
        setIn(months, `${y}-${pad2(d.getMonth() + 1)}`),
      f.amount,
      f.withholding,
      rate,
    );
    add(years.get(y) ?? setIn(years, y), f.amount, f.withholding, rate);
  }
  const list = (m: Map<string, IncomeAmounts>): IncomeBucket[] =>
    [...m.entries()]
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([key, v]) => ({ key, ...v }));
  return { months: list(months), years: list(years), missingFx };
}

function setIn(m: Map<string, IncomeAmounts>, key: string): IncomeAmounts {
  const v = zero();
  m.set(key, v);
  return v;
}

export interface IncomeTotals {
  trailing12m: IncomeAmounts;
  ytd: IncomeAmounts;
  allTime: IncomeAmounts;
  missingFx: number;
}

/**
 * Trailing 12 months (the last 365 days up to `now`), year to date (local calendar year of `now`)
 * and all-time totals. A dividend dated after `now` counts only toward all-time.
 */
export function incomeTotals(
  flows: readonly LedgerFlow[],
  rateAt: RateAt,
  now: number,
): IncomeTotals {
  const out: IncomeTotals = { trailing12m: zero(), ytd: zero(), allTime: zero(), missingFx: 0 };
  const since = now - YEAR_DAYS * DAY_MS;
  const year = new Date(now).getFullYear();
  for (const f of dividendsOnly(flows)) {
    const ms = Date.parse(f.time);
    if (Number.isNaN(ms)) continue;
    const rate = rateAt(f.currency, f.time);
    if (!usable(rate)) {
      out.missingFx++;
      continue;
    }
    add(out.allTime, f.amount, f.withholding, rate);
    if (ms > now) continue;
    if (ms > since) add(out.trailing12m, f.amount, f.withholding, rate);
    if (new Date(ms).getFullYear() === year) add(out.ytd, f.amount, f.withholding, rate);
  }
  return out;
}

/** Dividends received per symbol since `since` (ms, exclusive) up to `now`, base currency. */
export function receivedBySymbol(
  flows: readonly LedgerFlow[],
  rateAt: RateAt,
  since: number,
  now: number,
): Record<string, IncomeAmounts> {
  const out: Record<string, IncomeAmounts> = {};
  for (const f of dividendsOnly(flows)) {
    if (!f.symbol) continue;
    const ms = Date.parse(f.time);
    if (Number.isNaN(ms) || ms <= since || ms > now) continue;
    const rate = rateAt(f.currency, f.time);
    if (!usable(rate)) continue;
    add((out[f.symbol] ??= zero()), f.amount, f.withholding, rate);
  }
  return out;
}

/**
 * Past withholding per symbol as a share of the gross dividends (0 to 1), from the ledger.
 * Symbols without a dividend are absent (read as 0).
 */
export function withholdingRatios(
  flows: readonly LedgerFlow[],
  rateAt: RateAt,
): Record<string, number> {
  const sums: Record<string, IncomeAmounts> = {};
  for (const f of dividendsOnly(flows)) {
    if (!f.symbol) continue;
    const rate = rateAt(f.currency, f.time);
    if (!usable(rate)) continue;
    add((sums[f.symbol] ??= zero()), f.amount, f.withholding, rate);
  }
  const out: Record<string, number> = {};
  for (const [s, v] of Object.entries(sums)) {
    out[s] = v.gross > 0 ? Math.min(Math.max(v.withholding / v.gross, 0), 1) : 0;
  }
  return out;
}

// ---------------------------------------------------------------- forecast

export interface DividendPoint {
  /** Ex-dividend date, unix seconds. */
  t: number;
  amount: number | null;
}

export interface ForecastHolding {
  symbol: string;
  /** The position's currency (the ledger's). */
  currency: string;
  quantity: number;
  /**
   * Multiplier turning a provider amount into `currency` units (1/100 for a pence-quoted listing
   * kept in GBP, see the web app's `unitFactor`). Default 1.
   */
  unit?: number;
}

export interface ForecastMonth {
  /** `YYYY-MM`, UTC month of the projected ex-date. */
  key: string;
  gross: number;
  net: number;
}

export interface SymbolForecast {
  symbol: string;
  /** Number of past ex-dates projected. */
  count: number;
  /** Next 12 months, base currency. */
  gross: number;
  net: number;
}

export interface Forecast {
  /** 13 consecutive UTC months from the one containing `now` (the first and last are partial). */
  months: ForecastMonth[];
  bySymbol: SymbolForecast[];
  gross: number;
  net: number;
  /** Held symbols with no usable dividend in the last 365 days (or whose history failed to load). */
  noData: string[];
  /** Held symbols skipped for lack of an exchange rate. */
  missingFx: string[];
}

const monthKey = (y: number, m0: number): string => {
  const d = new Date(Date.UTC(y, m0, 1));
  return `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}`;
};

/**
 * "Last year repeats": every ex-date in the trailing 365 days (up to `now`) is projected one year
 * ahead, paying its amount times today's quantity. Ex-dates after `now` are ignored (the
 * projection of an earlier one already covers that slot), as are null amounts and positions with
 * no shares. `events[symbol]` undefined means no data (failed fetch). Special dividends cannot be
 * told from regular ones. `rate(ccy)` converts to the base at today's rate; `withholding(symbol)`
 * is the share (0 to 1) held back, giving the net estimate.
 */
export function forecast(
  events: Readonly<Record<string, readonly DividendPoint[] | null | undefined>>,
  positions: readonly ForecastHolding[],
  rate: (ccy: string) => number | null | undefined,
  now: number,
  withholding: (symbol: string) => number = () => 0,
): Forecast {
  const start = new Date(now);
  const y0 = start.getUTCFullYear();
  const m0 = start.getUTCMonth();
  const months: ForecastMonth[] = Array.from({ length: 13 }, (_, i) => ({
    key: monthKey(y0, m0 + i),
    gross: 0,
    net: 0,
  }));
  const index = new Map(months.map((m, i) => [m.key, i]));
  const out: Forecast = { months, bySymbol: [], gross: 0, net: 0, noData: [], missingFx: [] };
  const since = now - YEAR_DAYS * DAY_MS;

  for (const p of positions) {
    if (!(p.quantity > 0) || !Number.isFinite(p.quantity)) continue;
    const pts = (events[p.symbol] ?? []).filter(
      (e) =>
        Number.isFinite(e.t) &&
        e.t * 1000 > since &&
        e.t * 1000 <= now &&
        typeof e.amount === 'number' &&
        Number.isFinite(e.amount) &&
        e.amount > 0,
    );
    if (!pts.length) {
      out.noData.push(p.symbol);
      continue;
    }
    const r = rate(p.currency);
    if (!usable(r)) {
      out.missingFx.push(p.symbol);
      continue;
    }
    const share = Math.min(Math.max(withholding(p.symbol), 0), 1);
    const per = p.quantity * (p.unit ?? 1) * (r as number);
    const row: SymbolForecast = { symbol: p.symbol, count: 0, gross: 0, net: 0 };
    for (const e of pts) {
      const day = new Date(barDay(e.t) * DAY_MS);
      const key = monthKey(day.getUTCFullYear() + 1, day.getUTCMonth());
      const i = Math.min(Math.max(index.get(key) ?? (key < months[0]!.key ? 0 : 12), 0), 12);
      const gross = (e.amount as number) * per;
      const net = gross * (1 - share);
      months[i]!.gross += gross;
      months[i]!.net += net;
      row.count++;
      row.gross += gross;
      row.net += net;
    }
    out.gross += row.gross;
    out.net += row.net;
    out.bySymbol.push(row);
  }
  out.bySymbol.sort((a, b) => b.gross - a.gross || (a.symbol < b.symbol ? -1 : 1));
  return out;
}

/** `income / denominator` as a percent; null without a positive denominator or a finite income. */
function pctOf(
  income: number | null | undefined,
  denominator: number | null | undefined,
): number | null {
  if (typeof income !== 'number' || !Number.isFinite(income)) return null;
  if (typeof denominator !== 'number' || !Number.isFinite(denominator) || denominator <= 0)
    return null;
  return (income / denominator) * 100;
}

/** Forward income over the cost basis (both base currency), percent. */
export const yieldOnCost = pctOf;
/** Forward income over the current market value (both base currency), percent. */
export const currentYield = pctOf;
