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

/** Expected move (percent) of every chain loaded so far, so expiries compare without a request. */
const moves = new Map<string, number>();
const moveListeners = new Set<() => void>();
let movesVersion = 0;

export function subscribeMoves(listener: () => void): () => void {
  moveListeners.add(listener);
  return () => moveListeners.delete(listener);
}
export const readMovesVersion = (): number => movesVersion;
export const knownMovePct = (symbol: string, expiry: string): number | undefined =>
  moves.get(cacheKey(symbol, expiry));

function rememberMove(symbol: string, data: OptionsResponse): void {
  const pct = data.summary?.expectedMovePct;
  if (!data.expiry || typeof pct !== 'number') return;
  const key = cacheKey(symbol, data.expiry);
  if (moves.get(key) === pct) return;
  moves.set(key, pct);
  movesVersion += 1;
  moveListeners.forEach((l) => l());
}

/** Test hook: forget every cached answer. */
export function clearOptionsCache(): void {
  cache.clear();
  moves.clear();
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
  opts: { fresh?: boolean } = {},
): Promise<OptionsResponse> {
  const hit = opts.fresh ? undefined : cachedOptions(symbol, expiry);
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
  rememberMove(symbol, data);
  return data;
}

/** One listed expiry of the term structure; `t` is the expiry instant (unix seconds). */
export interface OptionsTermExpiry {
  /** ISO date. */
  expiry: string;
  t: number;
  daysToExpiry: number;
  /** At-the-money implied volatility as a fraction (0.25 is 25%). */
  atmIv: number;
  /** Price units. */
  expectedMove: number;
  /** Percent of spot (4.2 is 4.2%). */
  expectedMovePct: number;
  upper: number;
  lower: number;
}

/** `GET /api/options/{symbol}/term`: the expected move of each listed expiry within the horizon. */
export interface OptionsTermResponse {
  symbol: string;
  spot: number | null;
  /** Unix seconds the answer was computed at. */
  asOf: number;
  horizonDays: number;
  /** Some expiries could not be fetched (see `failed`); the rest is usable. */
  partial: boolean;
  /** Soonest first. */
  expiries: OptionsTermExpiry[];
  failed: { expiry: string; reason: string }[];
  /** Expiries without a usable implied volatility. */
  skipped: string[];
}

const termKey = (symbol: string, horizonDays: number): string =>
  `${symbol.toUpperCase()}|${horizonDays}`;

/** Newest-last cache of complete term answers by symbol and horizon. */
const termCache = new Map<string, { at: number; data: OptionsTermResponse }>();
/** Concurrent callers of one request share it. */
const termInflight = new Map<string, Promise<OptionsTermResponse>>();

/** Test hook: forget every cached answer. */
export function clearOptionsTermCache(): void {
  termCache.clear();
  termInflight.clear();
}

/**
 * The term structure within `horizonDays`, cached for a minute (complete answers only: failures
 * and `partial` answers are never cached, so a retry asks again); concurrent callers share one
 * request. Throws ApiError: 501 when the provider has no options, 404 when the symbol has none.
 */
export async function fetchOptionsTerm(
  symbol: string,
  horizonDays: number,
): Promise<OptionsTermResponse> {
  const key = termKey(symbol, horizonDays);
  const hit = termCache.get(key);
  if (hit && Date.now() - hit.at < OPTIONS_TTL_MS) return hit.data;
  const running = termInflight.get(key);
  if (running) return running;
  const request = requestJson<OptionsTermResponse>(
    'GET',
    `/options/${encodeURIComponent(symbol)}/term`,
    undefined,
    { query: { horizonDays } },
  )
    .then((data) => {
      termCache.delete(key);
      if (!data.partial) {
        termCache.set(key, { at: Date.now(), data });
        while (termCache.size > MAX_CACHED) {
          const oldest = termCache.keys().next();
          if (oldest.done) break;
          termCache.delete(oldest.value);
        }
      }
      return data;
    })
    .finally(() => termInflight.delete(key));
  termInflight.set(key, request);
  return request;
}
