/** `GET /api/options/{symbol}`: one expiry of the option chain with its implied-volatility summary. */
import { requestJson } from '../api/client';

export const OPTIONS_TTL_MS = 60 * 1000;
const MAX_CACHED = 24;

/** One option contract; every number may be missing (no quote, no trades, no IV solution). */
export interface OptionContract {
  contract: string;
  strike: number | null;
  last: number | null;
  bid: number | null;
  ask: number | null;
  change: number | null;
  volume: number | null;
  openInterest: number | null;
  /** Implied volatility as a fraction (0.25 is 25%). */
  iv: number | null;
  /** In the money at the current spot. */
  itm: boolean;
}

export interface OptionsSummary {
  daysToExpiry: number | null;
  atmStrike: number | null;
  /** Fraction (0.25 is 25%). */
  atmIv: number | null;
  /** Price units. */
  expectedMove: number | null;
  /** Percent of spot (4.2 is 4.2%). */
  expectedMovePct: number | null;
  upper: number | null;
  lower: number | null;
  /** ATM call plus ATM put. */
  straddle: number | null;
  putCallVolume: number | null;
  putCallOi: number | null;
}

export interface OptionsResponse {
  symbol: string;
  currency: string | null;
  spot: number | null;
  /** Listed expiries, ISO dates, soonest first. */
  expiries: string[];
  /** The expiry the chain is for. */
  expiry: string | null;
  calls: OptionContract[];
  puts: OptionContract[];
  summary: OptionsSummary;
}

const cacheKey = (symbol: string, expiry: string | undefined): string =>
  `${symbol.toUpperCase()}|${expiry ?? ''}`;

interface Entry {
  at: number;
  data: OptionsResponse;
}
/** Newest-last cache of the last answers by symbol and requested expiry. */
const cache = new Map<string, Entry>();

/** Test hook: forget every cached answer. */
export function clearOptionsCache(): void {
  cache.clear();
}

/** Cached answer younger than OPTIONS_TTL_MS, if any. */
export function cachedOptions(
  symbol: string,
  expiry?: string,
  now = Date.now(),
): OptionsResponse | undefined {
  const hit = cache.get(cacheKey(symbol, expiry));
  return hit && now - hit.at < OPTIONS_TTL_MS ? hit.data : undefined;
}

/**
 * Fetch the chain of `expiry` (the nearest when absent or not listed), cached for a minute;
 * failures are never cached. Throws ApiError: 501 when the provider has no options, 404 when
 * the symbol has none listed.
 */
export async function fetchOptions(
  symbol: string,
  expiry?: string,
  signal?: AbortSignal,
): Promise<OptionsResponse> {
  const hit = cachedOptions(symbol, expiry);
  if (hit) return hit;
  const data = await requestJson<OptionsResponse>(
    'GET',
    `/options/${encodeURIComponent(symbol)}`,
    undefined,
    { ...(expiry ? { query: { expiry } } : {}), ...(signal ? { signal } : {}) },
  );
  const key = cacheKey(symbol, expiry);
  cache.delete(key);
  cache.set(key, { at: Date.now(), data });
  while (cache.size > MAX_CACHED) {
    const oldest = cache.keys().next();
    if (oldest.done) break;
    cache.delete(oldest.value);
  }
  return data;
}
