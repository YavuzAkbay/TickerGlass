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

/** Content identity of a plan: equal for plans that load the same pairs to the same depth. */
export function fxPlanKey(plan: FxPlan | null): string {
  return plan ? `${plan.fx.map((f) => f.symbol).join(',')}|${plan.limit}` : '';
}

/** The answer of a finished load, tagged with what it was loaded for. */
export interface FxLoaded<L> {
  key: string;
  /** Foreign currencies the load asked for (a pair that failed is still covered: it falls back). */
  ccys: readonly string[];
  lookup: L;
}

/**
 * The lookup to use for `plan`. Exactly the loaded answer when its key matches; while a newer
 * plan is loading, the previous answer stays in use as long as it covers every needed currency
 * (so figures do not flicker back to today's rate on each refresh). Undefined when there is no
 * plan or nothing loaded covers the needed currencies.
 */
export function pickFxLookup<L>(plan: FxPlan | null, loaded: FxLoaded<L> | null): L | undefined {
  if (!plan || !loaded) return undefined;
  if (loaded.key === fxPlanKey(plan)) return loaded.lookup;
  return plan.fx.every((f) => loaded.ccys.includes(f.ccy)) ? loaded.lookup : undefined;
}

/** `prev` unless the UTC day of `cur` is a later one (then `cur`); keeps day-dependent plans fresh. */
export function refreshNow(prev: number, cur: number): number {
  return Math.floor(cur / DAY_MS) > Math.floor(prev / DAY_MS) ? cur : prev;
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

/** How long a cached answer is served: the last daily bar is today's partial one and moves. */
export const CLOSES_TTL_MS = 5 * 60_000;

/**
 * Memoizes daily-close requests per symbol so the Holdings valuation and the Performance tab
 * share one fetch. A cached answer serves any request for the same or a smaller `limit`; it is
 * dropped when it failed, when it is older than `CLOSES_TTL_MS` (the current day's bar is still
 * forming and the Performance tab does not overlay live quotes) or when the UTC day changed.
 */
export function cachedCloses(fetchCloses: FetchCloses, now: () => number = Date.now): FetchCloses {
  const cache = new Map<
    string,
    { limit: number; day: number; at: number; promise: Promise<DailyClose[]> }
  >();
  return (symbol, limit) => {
    const t = now();
    const day = Math.floor(t / DAY_MS);
    const hit = cache.get(symbol);
    if (hit && hit.day === day && t - hit.at < CLOSES_TTL_MS && hit.limit >= limit)
      return hit.promise;
    const promise = fetchCloses(symbol, limit);
    const entry = { limit, day, at: t, promise };
    cache.set(symbol, entry);
    promise.catch(() => {
      if (cache.get(symbol) === entry) cache.delete(symbol);
    });
    return promise;
  };
}
