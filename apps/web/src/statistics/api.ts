import { requestJson } from '../api/client';

/** An agency the server downloads from (`GET /api/statistics`). */
export interface StatsSource {
  id: string;
  name: string;
  url: string;
  licence: string;
  licenceUrl: string;
  usedToday: number;
  dailyCap: number;
  /** Unix seconds. */
  lastSuccess: number | null;
  lastError: string | null;
  pausedUntil: number | null;
}

export interface StatsArea {
  code: string;
  name: string;
  aliases: string[];
  enabled: boolean;
  series: { symbol: string; name: string; source: string; stored: number }[];
}

export interface StatsOverview {
  areas: StatsArea[];
  sources: StatsSource[];
  storage: { series: number; values: number; bytes: number };
  canEdit: boolean;
}

/** A value per month or per quarter. */
export type Every = 'month' | 'quarter';
/** Over a year, a month or a quarter; empty for the published values. */
export type SeriesChange = '' | 'YOY' | 'MOM' | 'QOQ';
export type SeriesForm = 'index' | 'percent' | 'points' | 'money';

/** Where a series comes from: `source` of `GET /api/symbols/STATS:...`. */
export interface SeriesSource {
  id: string;
  name: string;
  dataset: string;
  datasetUrl: string;
  licence: string;
  licenceUrl: string;
  unit: string;
  /** How values and their changes read, see `readingAt`. */
  form: SeriesForm;
  decimals: number;
  every: Every;
  /** Calculated by TickerGlass from the agency's values, not published by it. */
  calculated: boolean;
  /** The published series and its changes; empty when it has none. */
  variants: { symbol: string; change: SeriesChange }[];
  note: string;
  /** The notice the agency's licence asks for; empty when it asks for none. */
  statement: string;
  fetchedAt: number | null;
}

export const getStatistics = (): Promise<StatsOverview> =>
  requestJson<StatsOverview>('GET', '/statistics');

/** Ticks exactly `areas`; the values of the others are deleted. */
export const putAreas = (areas: string[]): Promise<StatsOverview> =>
  requestJson<StatsOverview>('PUT', '/statistics/areas', { areas });

export const clearStatistics = (): Promise<unknown> => requestJson('DELETE', '/statistics/cache');

export const getSeriesInfo = (
  symbol: string,
): Promise<{ symbol: string; name: string; source?: SeriesSource }> =>
  requestJson('GET', `/symbols/${encodeURIComponent(symbol)}`);
