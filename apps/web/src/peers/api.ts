/** `GET /api/peers/{symbol}`: companies of the same industry (else sector), closest market cap first. */
import { requestJson } from '../api/client';

export const PEERS_TTL_MS = 10 * 60 * 1000;
export const PEERS_LIMIT = 10;
const MAX_CACHED = 24;

export interface PeerRow {
  symbol: string;
  name: string | null;
  /** USD. */
  mcap: number | null;
  pe: number | null;
  fwdPe: number | null;
  /** Percent (3.2 means 3.2%). */
  divYield: number | null;
  /** Percent. */
  perf1y: number | null;
  /** Percent. */
  chg1d: number | null;
  /** The requested symbol's own row (listed first). */
  self: boolean;
}

export interface PeersResponse {
  symbol: string;
  sector: string | null;
  industry: string | null;
  /** What the peers share with the symbol; null when none were found. */
  basis: 'industry' | 'sector' | null;
  rows: PeerRow[];
}

const cacheKey = (symbol: string, limit: number): string => `${symbol.toUpperCase()}|${limit}`;

interface Entry {
  at: number;
  data: PeersResponse;
}
/** Newest-last cache of the last answers by symbol (the panel re-asks on every tab switch). */
const cache = new Map<string, Entry>();

/** Test hook: forget every cached answer. */
export function clearPeersCache(): void {
  cache.clear();
}

/** Cached answer for `symbol` younger than PEERS_TTL_MS, if any. */
export function cachedPeers(
  symbol: string,
  limit = PEERS_LIMIT,
  now = Date.now(),
): PeersResponse | undefined {
  const hit = cache.get(cacheKey(symbol, limit));
  return hit && now - hit.at < PEERS_TTL_MS ? hit.data : undefined;
}

/** Fetch the peers (cached for 10 minutes; failures are never cached). Throws ApiError. */
export async function fetchPeers(
  symbol: string,
  limit = PEERS_LIMIT,
  signal?: AbortSignal,
): Promise<PeersResponse> {
  const hit = cachedPeers(symbol, limit);
  if (hit) return hit;
  const data = await requestJson<PeersResponse>(
    'GET',
    `/peers/${encodeURIComponent(symbol)}`,
    undefined,
    { query: { limit }, ...(signal ? { signal } : {}) },
  );
  const key = cacheKey(symbol, limit);
  cache.delete(key);
  cache.set(key, { at: Date.now(), data });
  while (cache.size > MAX_CACHED) {
    const oldest = cache.keys().next();
    if (oldest.done) break;
    cache.delete(oldest.value);
  }
  return data;
}
