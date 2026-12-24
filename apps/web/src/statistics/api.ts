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
