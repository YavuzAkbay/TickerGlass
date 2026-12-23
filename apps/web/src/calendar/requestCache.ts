/** A 2-minute cache of GET answers by query, and the hook the calendar views read it through. */
import { useEffect, useState } from 'react';
import { errorMessage, requestJson } from '../api/client';

export const CALENDAR_TTL_MS = 2 * 60 * 1000;
const MAX_CACHED = 24;

export type Query = Record<string, string | number>;

export interface RequestCache<T> {
  /** Forget every cached answer (test hook). */
  clear(): void;
  /** Cached answer for `query` younger than CALENDAR_TTL_MS and asked on `day`, if any. */
  cached(query: Query, now?: number, day?: string): T | undefined;
  /** Fetch (cached for 2 minutes; failures are never cached). `day` only keys the cache: it
   * is not sent. Throws ApiError. */
  fetch(query: Query, signal?: AbortSignal, day?: string): Promise<T>;
}

export function createRequestCache<T>(path: string): RequestCache<T> {
  /** Newest-last (the panel re-asks on every tab switch). */
  const cache = new Map<string, { at: number; data: T }>();

  const keyOf = (query: Query, day: string) => `${day}|${JSON.stringify(query)}`;
  const cached = (query: Query, now = Date.now(), day = ''): T | undefined => {
    const hit = cache.get(keyOf(query, day));
    return hit && now - hit.at < CALENDAR_TTL_MS ? hit.data : undefined;
  };

  return {
    clear: () => cache.clear(),
    cached,
    async fetch(query, signal, day = '') {
      const key = keyOf(query, day);
      const hit = cached(query, Date.now(), day);
      if (hit) return hit;
      const data = await requestJson<T>('GET', path, undefined, {
        query,
        ...(signal ? { signal } : {}),
      });
      cache.delete(key);
      cache.set(key, { at: Date.now(), data });
      while (cache.size > MAX_CACHED) {
        const oldest = cache.keys().next();
        if (oldest.done) break;
        cache.delete(oldest.value);
      }
      return data;
    },
  };
}

export interface Answer<T> {
  /** The query asked, as JSON. */
  queryKey: string;
  /** The query, the calendar date it was asked on and the retry count. */
  key: string;
  data?: T | undefined;
  error?: string;
}

/**
 * What to show while `key` is wanted and `res` is the last settled request. When only the
 * date or the retry count moved on, the previous data of the same query stays up.
 */
export function pickAnswer<T>(
  res: Answer<T> | null,
  queryKey: string,
  key: string,
  warm: T | undefined,
) {
  const current = res && res.key === key ? res : null;
  const data = current?.data ?? warm ?? (res?.queryKey === queryKey ? res.data : undefined);
  return { data, error: current?.error ?? null, loading: !data && !current };
}

/**
 * The answer for `query`: refetches when it or `day` (the view's calendar date) changes,
 * aborts the request it replaces.
 */
export function useCachedRequest<T>(cache: RequestCache<T>, query: Query, day: string) {
  const [nonce, setNonce] = useState(0);
  const [res, setRes] = useState<Answer<T> | null>(null);
  const queryKey = JSON.stringify(query);
  const key = `${queryKey}|${day}|${nonce}`;

  useEffect(() => {
    const ctl = new AbortController();
    cache.fetch(JSON.parse(queryKey) as Query, ctl.signal, day).then(
      (data) => !ctl.signal.aborted && setRes({ queryKey, key, data }),
      (e: unknown) =>
        !ctl.signal.aborted &&
        // A failed refetch keeps what this query already showed.
        setRes((prev) => ({
          queryKey,
          key,
          data: prev?.queryKey === queryKey ? prev.data : undefined,
          error: errorMessage(e),
        })),
    );
    return () => ctl.abort();
  }, [cache, queryKey, day, key]);

  // Within the cache window the previous answer for these filters shows at once.
  const warm = nonce === 0 ? cache.cached(query, undefined, day) : undefined;
  return {
    ...pickAnswer(res, queryKey, key, warm),
    retry: () => setNonce((n) => n + 1),
  };
}
