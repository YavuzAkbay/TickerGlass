/** `GET /api/calendar`: earnings and ex-dividend dates across a scope (watchlists or a screener class). */
import { CALENDAR_TTL_MS, createRequestCache } from './requestCache';

export { CALENDAR_TTL_MS };

export const CALENDAR_SCOPES = ['watchlists', 'stocks', 'etfs', 'crypto', 'commodities'] as const;
export type CalendarScope = (typeof CALENDAR_SCOPES)[number];

export const CALENDAR_KINDS = ['earnings', 'dividend'] as const;
export type CalendarKind = (typeof CALENDAR_KINDS)[number];

export const CALENDAR_RANGES = [7, 14, 30, 90] as const;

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
  /** Unix seconds (UTC). */
  start: number;
  end: number;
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

export const calendarCache = createRequestCache<CalendarResponse>('/calendar');

/** Test hook: forget every cached answer. */
export function clearCalendarCache(): void {
  calendarCache.clear();
}

/** Cached answer for `p` younger than CALENDAR_TTL_MS, if any. */
export function cachedCalendar(p: CalendarParams, now = Date.now()): CalendarResponse | undefined {
  return calendarCache.cached(calendarQuery(p), now);
}

/** Fetch the calendar (cached for 2 minutes; failures are never cached). Throws ApiError. */
export function fetchCalendar(p: CalendarParams, signal?: AbortSignal): Promise<CalendarResponse> {
  return calendarCache.fetch(calendarQuery(p), signal);
}
