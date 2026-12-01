/** `GET /api/calendar`: earnings and ex-dividend dates across a scope (watchlists or a screener class). */
import { requestJson } from '../api/client';

export const CALENDAR_SCOPES = ['watchlists', 'stocks', 'etfs', 'crypto', 'commodities'] as const;
export type CalendarScope = (typeof CALENDAR_SCOPES)[number];

export const CALENDAR_KINDS = ['earnings', 'dividend'] as const;
export type CalendarKind = (typeof CALENDAR_KINDS)[number];

export const CALENDAR_RANGES = [7, 14, 30, 90] as const;

export const CALENDAR_TTL_MS = 2 * 60 * 1000;
const MAX_CACHED = 24;

export interface CalendarParams {
  scope: CalendarScope;
  kinds: readonly CalendarKind[];
  /** 1..90. */
  days: number;
  /** Server caps at 500. */
  limit?: number;
}

export interface CalendarItem {
  symbol: string;
  name: string;
  kind: CalendarKind;
  /** Unix seconds (UTC). Earnings dates may be provider estimates. */
  t: number;
  mcap: number | null;
  /** Dividend yield in percent (dividend items). */
  yieldPct?: number | null;
}

export interface CalendarResponse {
  scope: CalendarScope;
  start: string;
  end: string;
  /** Soonest first. */
  items: CalendarItem[];
}

export function calendarQuery(p: CalendarParams): Record<string, string | number> {
  return {
    scope: p.scope,
    kinds: p.kinds.join(','),
    days: p.days,
    ...(p.limit !== undefined ? { limit: p.limit } : {}),
  };
}

interface Entry {
  at: number;
  data: CalendarResponse;
}
/** Newest-last cache of the last answers by query (the panel re-asks on every tab switch). */
const cache = new Map<string, Entry>();

/** Test hook: forget every cached answer. */
export function clearCalendarCache(): void {
  cache.clear();
}

/** Cached answer for `p` younger than CALENDAR_TTL_MS, if any. */
export function cachedCalendar(p: CalendarParams, now = Date.now()): CalendarResponse | undefined {
  const hit = cache.get(JSON.stringify(calendarQuery(p)));
  return hit && now - hit.at < CALENDAR_TTL_MS ? hit.data : undefined;
}

/** Fetch the calendar (cached for 2 minutes; failures are never cached). Throws ApiError. */
export async function fetchCalendar(
  p: CalendarParams,
  signal?: AbortSignal,
): Promise<CalendarResponse> {
  const query = calendarQuery(p);
  const key = JSON.stringify(query);
  const hit = cachedCalendar(p);
  if (hit) return hit;
  const data = await requestJson<CalendarResponse>('GET', '/calendar', undefined, {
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
}
