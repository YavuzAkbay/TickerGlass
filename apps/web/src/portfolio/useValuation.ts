import {
  computeLedger,
  historicalFxFromSeries,
  valuate,
  type HistoricalFx,
  type Ledger,
  type Valuation,
} from '@tickerglass/portfolio';
import { useEffect, useMemo, useState } from 'react';
import type { Portfolio, Transaction } from '../api/portfolio';
import { useLiveQuotes } from '../quotes/hooks';
import { fetchDailyCloses } from './dailyFeed';
import { loadFxHistory, planFxHistory } from './fxHistory';
import { foreignCurrencies, fxSymbol, toTxs } from './model';
import { toLedgerUnit } from './subunit';

/** Ledger of the portfolio's transactions with its cost method. */
export function useLedger(portfolio: Portfolio | null, rows: readonly Transaction[]): Ledger {
  const method = portfolio?.costMethod ?? 'fifo';
  return useMemo(() => computeLedger(toTxs(rows), { costMethod: method }), [rows, method]);
}

/**
 * Daily FX history of every foreign currency in `rows`, as a lookup of the rate on a
 * transaction's date. Undefined until loaded, and when nothing is foreign or the load failed
 * (valuation then uses today's rate everywhere). A pair that fails individually is simply
 * missing from the lookup; the valuation flags those dates (`missingHistoricalFx`).
 */
export function useFxHistory(
  portfolio: Portfolio | null,
  rows: readonly Transaction[],
): HistoricalFx | undefined {
  const base = portfolio?.baseCurrency ?? 'USD';
  const [now] = useState(() => Date.now());
  const plan = useMemo(() => planFxHistory(rows, base, now), [rows, base, now]);
  // The answer is tagged with the plan it belongs to; any other plan means "not loaded yet".
  const [loaded, setLoaded] = useState<{ plan: typeof plan; lookup: HistoricalFx } | null>(null);
  useEffect(() => {
    if (!plan) return;
    const ac = new AbortController();
    loadFxHistory(plan, fetchDailyCloses, ac.signal)
      .then(({ series }) => setLoaded({ plan, lookup: historicalFxFromSeries(series) }))
      .catch(() => {
        /* aborted, or every pair failed: stay on today's rate */
      });
    return () => ac.abort();
  }, [plan]);
  return plan && loaded?.plan === plan ? loaded.lookup : undefined;
}

/**
 * Live valuation: last prices of the open positions and FX pairs (`{CCY}{BASE}=X`) from the
 * quote stream, converted into the base currency. Sub-unit quotes (GBp, ZAc, ILA) are rescaled
 * to the position's major currency first. With `historical` (see `useFxHistory`) cost basis,
 * realized P&L, dividends and fees are converted at the rate of their own date.
 */
export function useValuation(
  portfolio: Portfolio | null,
  ledger: Ledger,
  historical?: HistoricalFx,
): Valuation {
  const base = portfolio?.baseCurrency ?? 'USD';
  const { held, fxSyms } = useMemo(() => {
    const open = ledger.positions.filter((p) => p.quantity > 0);
    const ccys = new Set<string>(open.map((p) => p.currency));
    for (const c of Object.keys(ledger.cash)) ccys.add(c);
    return {
      held: open.map((p) => ({ symbol: p.symbol, currency: p.currency })),
      fxSyms: foreignCurrencies(
        [...ccys].map((currency) => ({ currency })),
        base,
      ).map((c) => fxSymbol(c, base)),
    };
  }, [ledger, base]);
  const symbols = useMemo(() => [...held.map((h) => h.symbol), ...fxSyms], [held, fxSyms]);
  const quotes = useLiveQuotes(symbols);
  return useMemo(() => {
    const prices: Record<string, number | undefined> = {};
    const prev: Record<string, number | undefined> = {};
    for (const { symbol: s, currency } of held) {
      const q = quotes[s];
      // LSE/JSE/TASE quote in pence/cents/agorot; the ledger is usually in the major unit.
      prices[s] = toLedgerUnit(q?.last ?? undefined, q?.currency, currency);
      prev[s] = toLedgerUnit(q?.prevClose ?? undefined, q?.currency, currency);
    }
    return valuate(
      ledger,
      prices,
      (ccy) => quotes[fxSymbol(ccy, base)]?.last ?? undefined,
      base,
      prev,
      historical,
    );
  }, [ledger, quotes, held, base, historical]);
}
