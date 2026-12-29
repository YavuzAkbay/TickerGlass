/** Daily performance history of a portfolio: loaded once, read by the top curve and the Performance tab. */
import { performance, type PerformanceResult } from '@tickerglass/portfolio';
import { useEffect, useMemo, useState } from 'react';
import { errorMessage } from '../api/client';
import type { Portfolio, Transaction } from '../api/portfolio';
import { useLiveQuotes } from '../quotes/hooks';
import {
  adjustSubunits,
  loadPerformanceData,
  planBars,
  symbolCurrencies,
  type BarsPlan,
  type PerformanceData,
} from './barsPlan';
import { fetchDailyCloses } from './dailyFeed';
import { refreshNow } from './fxHistory';
import { toTxs, tradedSymbols } from './model';

export type HistoryLoad =
  | { state: 'idle' }
  | { state: 'loading' }
  | { state: 'ready'; data: PerformanceData }
  | { state: 'error'; message: string };

export interface PerformanceHistory {
  load: HistoryLoad;
  retry: () => void;
  result: PerformanceResult | null;
}

export function usePerformance(
  portfolio: Portfolio | null,
  transactions: readonly Transaction[],
): PerformanceHistory {
  const base = portfolio?.baseCurrency ?? 'USD';
  const bench = portfolio?.benchmark ?? null;
  const costMethod = portfolio?.costMethod ?? 'fifo';

  // The panel stays open for days: move to the new day's history on focus and on a slow timer.
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const check = () => setNow((prev) => refreshNow(prev, Date.now()));
    const timer = window.setInterval(check, 10 * 60_000);
    document.addEventListener('visibilitychange', check);
    window.addEventListener('focus', check);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', check);
      window.removeEventListener('focus', check);
    };
  }, []);
  const plan = useMemo(
    () => planBars(transactions, base, bench, now),
    [transactions, base, bench, now],
  );
  // The outcome is tagged with the plan and attempt it answers; any other means "still loading".
  const [nonce, setNonce] = useState(0);
  const [outcome, setOutcome] = useState<{
    plan: BarsPlan;
    nonce: number;
    load: HistoryLoad;
  } | null>(null);
  useEffect(() => {
    if (!plan) return;
    const ac = new AbortController();
    loadPerformanceData(plan, fetchDailyCloses, ac.signal)
      .then((data) => setOutcome({ plan, nonce, load: { state: 'ready', data } }))
      .catch((e: unknown) => {
        if (!ac.signal.aborted)
          setOutcome({ plan, nonce, load: { state: 'error', message: errorMessage(e) } });
      });
    return () => ac.abort();
  }, [plan, nonce]);
  const load: HistoryLoad = !plan
    ? { state: 'idle' }
    : outcome?.plan === plan && outcome.nonce === nonce
      ? outcome.load
      : { state: 'loading' };
  const data = load.state === 'ready' ? load.data : null;

  // Bars carry no currency: LSE/JSE/TASE closes are in pence/cents/agorot, so take the quote
  // currency from the live quote and rescale into the ledger currency.
  const traded = useMemo(() => tradedSymbols(transactions), [transactions]);
  const quotes = useLiveQuotes(traded);
  // Only the currencies matter: keep the memo below stable across price ticks.
  const ccyKey = traded.map((s) => quotes[s]?.currency ?? '').join('|');
  const quoteCcy = useMemo(() => {
    const out: Record<string, string> = {};
    ccyKey.split('|').forEach((c, i) => {
      const s = traded[i];
      if (s && c) out[s] = c;
    });
    return out;
  }, [ccyKey, traded]);
  const ledgerCcy = useMemo(() => symbolCurrencies(transactions), [transactions]);

  const result = useMemo(() => {
    if (!data) return null;
    const d = adjustSubunits(data, ledgerCcy, (s) => quoteCcy[s]);
    return performance(toTxs(transactions), {
      closes: d.closes,
      fx: d.fx,
      ...(d.benchmark ? { benchmark: d.benchmark } : {}),
      base,
      costMethod,
    });
  }, [data, transactions, base, costMethod, ledgerCcy, quoteCcy]);

  return { load, retry: () => setNonce((n) => n + 1), result };
}
