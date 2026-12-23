/**
 * Data of the symbol detail sections. Each endpoint has an in-memory cache per symbol:
 * `/fundamentals` and `/events` cost several upstream credits, so they are kept for hours
 * and asked for at `background` priority (they yield to the chart's own requests).
 */
import { requestJson } from '../api/client';
import { getFilings, type FilingsResponse } from '../api/filings';
import { getHolders, type HoldersResponse } from '../api/holders';
import { insidersPath, type InsidersResponse } from '../api/insiders';
import type {
  Fundamentals,
  FundamentalsInfo,
  FundamentalsStatement,
  NewsItem,
  Performance,
} from '../api/types';
import type { EventsResponse } from '../events/api';
import { createTtlCache, type TtlCache } from './cache';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

export const FUNDAMENTALS_TTL_MS = 6 * HOUR;
export const EVENTS_TTL_MS = 6 * HOUR;
export const INSIDERS_TTL_MS = 30 * MINUTE;
export const FILINGS_TTL_MS = 30 * MINUTE;
export const HOLDERS_TTL_MS = 6 * HOUR;
/** Non-`ok` holders answers (disabled, no data yet, ...) change when an admin acts. */
export const HOLDERS_SHORT_TTL_MS = MINUTE;
export const NEWS_TTL_MS = 5 * MINUTE;
export const PERFORMANCE_TTL_MS = 5 * MINUTE;
const MAX_SYMBOLS = 200;

export const BACKGROUND = { 'X-TickerGlass-Priority': 'background' } as const;

/** Upper-case cache key / path segment source of a symbol. */
export const symbolKey = (symbol: string): string => symbol.trim().toUpperCase();

const path = (kind: string, key: string): string => `/${kind}/${encodeURIComponent(key)}`;

/** `/fundamentals` info plus the fields the detail pane reads from it. */
export type SymbolInfoStats = FundamentalsInfo & {
  averageVolume?: number | null;
  sharesOutstanding?: number | null;
};

export const performanceCache: TtlCache<Performance> = createTtlCache({
  ttlMs: PERFORMANCE_TTL_MS,
  max: MAX_SYMBOLS,
  load: (key) => requestJson<Performance>('GET', path('performance', key)),
});

export const eventsCache: TtlCache<EventsResponse> = createTtlCache({
  ttlMs: EVENTS_TTL_MS,
  max: MAX_SYMBOLS,
  load: (key) =>
    requestJson<EventsResponse>('GET', path('events', key), undefined, { headers: BACKGROUND }),
});

/** Form 4 trades (the server refreshes from SEC at most every few hours). */
export const insidersCache: TtlCache<InsidersResponse> = createTtlCache({
  ttlMs: INSIDERS_TTL_MS,
  max: MAX_SYMBOLS,
  load: (key) =>
    requestJson<InsidersResponse>('GET', insidersPath(key), undefined, { headers: BACKGROUND }),
});

/** SEC filing list (the server refreshes from SEC at most hourly). */
export const filingsCache: TtlCache<FilingsResponse> = createTtlCache({
  ttlMs: FILINGS_TTL_MS,
  max: MAX_SYMBOLS,
  load: (key) => getFilings(key, undefined, BACKGROUND),
});

/** 13F institutional holders (quarterly data; the server reads its own ingested tables). */
export const holdersCache: TtlCache<HoldersResponse> = createTtlCache({
  ttlMs: HOLDERS_TTL_MS,
  max: MAX_SYMBOLS,
  load: (key) => getHolders(key, undefined, BACKGROUND),
  ttlFor: (r) => (r.status === 'ok' ? HOLDERS_TTL_MS : HOLDERS_SHORT_TTL_MS),
});

/** Only the `info` block is kept: the statements are large and unused here. */
export const fundamentalsCache: TtlCache<SymbolInfoStats> = createTtlCache({
  ttlMs: FUNDAMENTALS_TTL_MS,
  max: MAX_SYMBOLS,
  load: async (key) => {
    const f = await requestJson<Fundamentals>('GET', path('fundamentals', key), undefined, {
      headers: BACKGROUND,
    });
    return f.info ?? {};
  },
});

/** What the earnings recap reads of `/fundamentals`: the info block and the quarterly income statement. */
export interface QuarterlyFundamentals {
  info: FundamentalsInfo;
  income: FundamentalsStatement | null;
}

export const quarterlyCache: TtlCache<QuarterlyFundamentals> = createTtlCache({
  ttlMs: FUNDAMENTALS_TTL_MS,
  max: MAX_SYMBOLS,
  load: async (key) => {
    const f = await requestJson<Fundamentals>('GET', path('fundamentals', key), undefined, {
      headers: BACKGROUND,
    });
    return { info: f.info ?? {}, income: f.financials?.quarterly?.income ?? null };
  },
});

export const NEWS_LIMIT = 8;

export const newsCache: TtlCache<NewsItem[]> = createTtlCache({
  ttlMs: NEWS_TTL_MS,
  max: MAX_SYMBOLS,
  load: async (key) => {
    const items = await requestJson<NewsItem[]>('GET', path('news', key), undefined, {
      headers: BACKGROUND,
      query: { limit: NEWS_LIMIT },
    });
    return Array.isArray(items) ? items : [];
  },
});

const insiderListeners = new Set<() => void>();

/** Run `fn` whenever the cached insider data was dropped (e.g. the SEC User-Agent changed). */
export function onInsidersInvalidated(fn: () => void): () => void {
  insiderListeners.add(fn);
  return () => void insiderListeners.delete(fn);
}

/** Forget cached 13F holders (the admin toggled the data set or ingested a new one). */
export function invalidateHolders(): void {
  holdersCache.clear();
}

/** Forget cached insider and filing data and tell its users (chart markers) to reload. */
export function invalidateInsiders(): void {
  insidersCache.clear();
  filingsCache.clear();
  holdersCache.clear();
  for (const fn of [...insiderListeners]) fn();
}

/** Test hook: forget everything cached. */
export function clearSymbolInfoCaches(): void {
  for (const c of [
    performanceCache,
    eventsCache,
    fundamentalsCache,
    quarterlyCache,
    newsCache,
    insidersCache,
    filingsCache,
    holdersCache,
  ])
    c.clear();
}
