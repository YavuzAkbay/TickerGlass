/** Daily FX history for historical-rate valuation: what to load, and a fetch cache. Pure (the feed is injected). */
import type { DailyClose } from '@tickerglass/portfolio';
import type { Transaction } from '../api/portfolio';
import { loadPerformanceData, MAX_DAILY_BARS, type FetchCloses } from './barsPlan';
import { foreignCurrencies, fxSymbol } from './model';

const DAY_MS = 86_400_000;
/** Days before the first transaction, so a trade on a holiday still finds a prior close. */
const LEAD_DAYS = 10;

export interface FxPlan {
  /** Foreign currency -> quote symbol of its pair into the base (`EURUSD=X`). */
  fx: { ccy: string; symbol: string }[];
  /** Daily bars per request: calendar days back to the first transaction, bounded. */
  limit: number;
}

/**
 * The FX pairs and depth needed to convert every transaction at its own date. Null when no
 * transaction is in a foreign currency (nothing to convert). Deeper than MAX_DAILY_BARS days is
 * cut: older transactions then fall back to today's rate (the valuation flags it).
 */
export function planFxHistory(
  txs: readonly Pick<Transaction, 'time' | 'currency'>[],
  base: string,
  nowMs: number,
): FxPlan | null {
  const ccys = foreignCurrencies(txs, base);
  if (ccys.length === 0) return null;
  let first = Infinity;
  for (const t of txs) {
    const ms = Date.parse(t.time);
    if (!Number.isNaN(ms) && ms < first) first = ms;
  }
  if (!Number.isFinite(first)) return null;
  const days = Math.ceil((nowMs - first) / DAY_MS) + LEAD_DAYS;
  return {
    fx: ccys.map((ccy) => ({ ccy, symbol: fxSymbol(ccy, base) })),
    limit: Math.max(30, Math.min(MAX_DAILY_BARS, days)),
  };
}

/** Series per currency; a pair that failed to load is simply absent (those dates fall back). */
export async function loadFxHistory(
  plan: FxPlan,
  fetchCloses: FetchCloses,
  signal?: AbortSignal,
): Promise<{ series: Record<string, DailyClose[]>; failed: string[] }> {
  const data = await loadPerformanceData(
    { symbols: [], fx: plan.fx, benchmark: null, limit: plan.limit },
    fetchCloses,
    signal,
  );
  return { series: data.fx, failed: data.failed };
}

/**
 * Memoizes daily-close requests per symbol so the Holdings valuation and the Performance tab
 * share one fetch. A cached answer serves any request for the same or a smaller `limit`; it is
 * dropped when it failed or when the UTC day changed (new bars exist).
 */
export function cachedCloses(fetchCloses: FetchCloses, now: () => number = Date.now): FetchCloses {
  const cache = new Map<string, { limit: number; day: number; promise: Promise<DailyClose[]> }>();
  return (symbol, limit) => {
    const day = Math.floor(now() / DAY_MS);
    const hit = cache.get(symbol);
    if (hit && hit.day === day && hit.limit >= limit) return hit.promise;
    const promise = fetchCloses(symbol, limit);
    const entry = { limit, day, promise };
    cache.set(symbol, entry);
    promise.catch(() => {
      if (cache.get(symbol) === entry) cache.delete(symbol);
    });
    return promise;
  };
}
