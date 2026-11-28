import type { HistoricalFx } from './fxHistory';
import type { Ledger } from './ledger';

/** Base-currency units per 1 unit of `ccy`, or undefined when unknown. Not called for the base itself. */
export type FxLookup = (ccy: string) => number | undefined;

export interface ValuationRow {
  symbol: string;
  currency: string;
  quantity: number;
  avgCost: number;
  /** Cost basis in the row's own currency. */
  costBasis: number;
  last: number | null;
  /** Own currency. Null when there is no price. */
  marketValue: number | null;
  unrealized: number | null;
  unrealizedPct: number | null;
  dayChange: number | null;
  dayChangePct: number | null;
  /**
   * Realized P&L, net dividends and fees for this symbol, own currency (other payment currencies
   * converted at their transaction date when a historical lookup is given, else at today's rate).
   */
  realized: number;
  dividends: number;
  fees: number;
  fxRate: number | null;
  /** Base-currency values; null when the price or the FX rate is missing. */
  marketValueBase: number | null;
  /** Each buy converted at its own date's rate when a historical lookup is given. */
  costBasisBase: number | null;
  /** marketValueBase - costBasisBase (price effect + FX effect). */
  unrealizedBase: number | null;
  /** Part of `unrealizedBase` from price moves: (marketValue - costBasis) at today's rate. */
  unrealizedPriceBase: number | null;
  /** Part of `unrealizedBase` from FX moves: costBasis at today's rate - costBasisBase. */
  unrealizedFxBase: number | null;
  /** Some buy had no historical rate and was converted at today's rate (its FX effect is 0). */
  fxHistoryMissing: boolean;
  dayChangeBase: number | null;
  /** marketValueBase / totals.marketValue (0..1); null when the row is excluded from totals. */
  weight: number | null;
  priceMissing: boolean;
  fxMissing: boolean;
}

export interface CashRow {
  currency: string;
  amount: number;
  fxRate: number | null;
  valueBase: number | null;
  fxMissing: boolean;
}

export interface ValuationTotals {
  /** Holdings only (rows with price and FX). */
  marketValue: number;
  costBasis: number;
  unrealized: number;
  unrealizedPct: number | null;
  /** Part of `unrealized` caused by FX moves since the buys (0 without a historical lookup). */
  unrealizedFx: number;
  dayChange: number;
  dayChangePct: number | null;
  realized: number;
  dividends: number;
  interest: number;
  /** Account `fee` transactions. */
  fees: number;
  withholding: number;
  /** Cash across currencies that could be converted. */
  cash: number;
  /** marketValue + cash. */
  totalValue: number;
  /** realized + unrealized + dividends + interest - fees. */
  totalReturn: number;
}

export interface Valuation {
  base: string;
  rows: ValuationRow[];
  cash: CashRow[];
  totals: ValuationTotals;
  /** Symbols held without a usable price. */
  missingPrices: string[];
  /** Currencies without an FX rate (excluded from totals). */
  missingFx: string[];
  /**
   * Currencies where a historical rate was needed but unknown, so today's rate was used for that
   * transaction (empty without a historical lookup).
   */
  missingHistoricalFx: string[];
}

const ok = (n: number | undefined | null): n is number =>
  typeof n === 'number' && Number.isFinite(n);

export function valuate(
  ledger: Ledger,
  prices: Record<string, number | undefined>,
  fx: FxLookup,
  base: string,
  prevClose?: Record<string, number | undefined>,
  /**
   * Optional: convert each transaction at the rate of its own date (cost basis, realized P&L,
   * dividends, interest, fees) instead of today's. Without it everything uses `fx`. Prices, cash
   * and the market value always use today's rate.
   */
  historical?: HistoricalFx,
): Valuation {
  const missingFx = new Set<string>();
  const missingHistorical = new Set<string>();
  const missingPrices: string[] = [];
  const rateCache = new Map<string, number | null>();
  const rateOf = (ccy: string): number | null => {
    if (ccy === base) return 1;
    let r = rateCache.get(ccy);
    if (r === undefined) {
      const v = fx(ccy);
      r = ok(v) && v > 0 ? v : null;
      rateCache.set(ccy, r);
    }
    if (r === null) missingFx.add(ccy);
    return r;
  };

  /** Rate of `ccy` at `time`: historical when available, else today's (flagged when a lookup was given). */
  const resolveAt = (ccy: string, time: string): { rate: number | null; fallback: boolean } => {
    if (ccy === base) return { rate: 1, fallback: false };
    if (historical) {
      const h = historical(ccy, time);
      if (ok(h) && h > 0) return { rate: h, fallback: false };
    }
    const r = rateOf(ccy);
    const fallback = historical !== undefined && r !== null;
    if (fallback) missingHistorical.add(ccy);
    return { rate: r, fallback };
  };
  const rateAt = (ccy: string, time: string): number | null => resolveAt(ccy, time).rate;

  /** Own-currency amount of a payment made in another currency, converted via the base at its date. */
  const crossAmount = (amount: number, ccy: string, own: string, time: string): number | null => {
    const from = rateAt(ccy, time);
    const to = rateAt(own, time);
    return from === null || to === null ? null : (amount * from) / to;
  };

  const sumCross = (pos: Ledger['positions'][number], kind: 'dividend' | 'fee'): number => {
    let sum = 0;
    for (const f of ledger.flows) {
      if (f.kind !== kind || !f.crossCurrency || f.symbol !== pos.symbol) continue;
      const v = crossAmount(f.amount, f.currency, pos.currency, f.time);
      if (v !== null) sum += v;
    }
    return sum;
  };

  const rows: ValuationRow[] = [];
  for (const pos of ledger.positions) {
    if (pos.quantity <= 0) continue;
    const rate = rateOf(pos.currency);
    const price = prices[pos.symbol];
    const last = ok(price) ? price : null;
    const prev = prevClose?.[pos.symbol];
    const marketValue = last === null ? null : last * pos.quantity;
    const unrealized = marketValue === null ? null : marketValue - pos.costBasis;
    const dayChange = last !== null && ok(prev) ? (last - prev) * pos.quantity : null;
    let costBase: number | null = null;
    let historyMissing = false;
    if (rate !== null) {
      costBase = 0;
      for (const l of pos.costLayers) {
        const { rate: r, fallback } = resolveAt(pos.currency, l.time);
        if (fallback) historyMissing = true;
        costBase += l.cost * (r ?? rate);
      }
    }
    const marketValueBase = marketValue !== null && rate !== null ? marketValue * rate : null;
    const costBasisBase = marketValue !== null && costBase !== null ? costBase : null;
    const unrealizedBase =
      marketValueBase !== null && costBasisBase !== null ? marketValueBase - costBasisBase : null;
    const unrealizedFxBase =
      unrealizedBase !== null && rate !== null && costBasisBase !== null
        ? pos.costBasis * rate - costBasisBase
        : null;
    const prevValue = ok(prev) ? prev * pos.quantity : 0;
    if (last === null) missingPrices.push(pos.symbol);
    rows.push({
      symbol: pos.symbol,
      currency: pos.currency,
      quantity: pos.quantity,
      avgCost: pos.avgCost,
      costBasis: pos.costBasis,
      last,
      marketValue,
      unrealized,
      unrealizedPct:
        unrealized !== null && pos.costBasis > 0 ? (unrealized / pos.costBasis) * 100 : null,
      dayChange,
      dayChangePct: dayChange !== null && prevValue > 0 ? (dayChange / prevValue) * 100 : null,
      realized: pos.realized,
      dividends: pos.dividends + sumCross(pos, 'dividend'),
      fees: pos.fees + sumCross(pos, 'fee'),
      fxRate: rate,
      marketValueBase,
      costBasisBase,
      unrealizedBase,
      unrealizedPriceBase:
        unrealizedBase !== null && unrealizedFxBase !== null
          ? unrealizedBase - unrealizedFxBase
          : null,
      unrealizedFxBase,
      fxHistoryMissing: historyMissing,
      dayChangeBase: dayChange !== null && rate !== null ? dayChange * rate : null,
      weight: null,
      priceMissing: last === null,
      fxMissing: rate === null,
    });
  }

  let marketValue = 0;
  let costBasis = 0;
  let unrealized = 0;
  let unrealizedFx = 0;
  let dayChange = 0;
  let dayPrev = 0;
  for (const r of rows) {
    if (r.marketValueBase === null || r.costBasisBase === null || r.unrealizedBase === null)
      continue;
    marketValue += r.marketValueBase;
    costBasis += r.costBasisBase;
    unrealized += r.unrealizedBase;
    unrealizedFx += r.unrealizedFxBase ?? 0;
    if (r.dayChangeBase !== null && r.last !== null && r.fxRate !== null) {
      dayChange += r.dayChangeBase;
      dayPrev += (r.marketValue ?? 0) * r.fxRate - r.dayChangeBase;
    }
  }
  for (const r of rows) {
    if (r.marketValueBase !== null && marketValue > 0) r.weight = r.marketValueBase / marketValue;
  }

  const cash: CashRow[] = [];
  let cashBase = 0;
  for (const ccy of Object.keys(ledger.cash).sort()) {
    const amount = ledger.cash[ccy] ?? 0;
    if (Math.abs(amount) < 1e-9) continue;
    const rate = rateOf(ccy);
    const valueBase = rate === null ? null : amount * rate;
    if (valueBase !== null) cashBase += valueBase;
    cash.push({ currency: ccy, amount, fxRate: rate, valueBase, fxMissing: rate === null });
  }

  let realized = 0;
  let dividends = 0;
  let interest = 0;
  let fees = 0;
  let withholding = 0;
  for (const re of ledger.realizations) {
    const sellRate = rateAt(re.currency, re.time);
    if (sellRate === null) continue;
    let pnl = re.proceeds * sellRate;
    let complete = true;
    for (const sl of re.slices) {
      const r = rateAt(re.currency, sl.time);
      if (r === null) {
        complete = false;
        break;
      }
      pnl -= sl.cost * r;
    }
    if (complete) realized += pnl;
  }
  for (const f of ledger.flows) {
    const rate = rateAt(f.currency, f.time);
    if (rate === null) continue;
    if (f.kind === 'dividend') dividends += f.amount * rate;
    else if (f.kind === 'interest') interest += f.amount * rate;
    else fees += f.amount * rate;
    withholding += f.withholding * rate;
  }

  return {
    base,
    rows,
    cash,
    totals: {
      marketValue,
      costBasis,
      unrealized,
      unrealizedPct: costBasis > 0 ? (unrealized / costBasis) * 100 : null,
      unrealizedFx,
      dayChange,
      dayChangePct: dayPrev > 0 ? (dayChange / dayPrev) * 100 : null,
      realized,
      dividends,
      interest,
      fees,
      withholding,
      cash: cashBase,
      totalValue: marketValue + cashBase,
      totalReturn: realized + unrealized + dividends + interest - fees,
    },
    missingPrices,
    missingFx: [...missingFx].sort(),
    missingHistoricalFx: [...missingHistorical].sort(),
  };
}
