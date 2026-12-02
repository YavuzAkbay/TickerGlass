/** Typed client for `/api/local` (docs/design/local-bars.md, docs/local-data.md). */
import { ApiError, requestJson } from '../api/client';

export interface LocalSeries {
  interval: string;
  bars: number;
  /** Unix seconds of the first and last bar open. */
  from: number;
  to: number;
}

export interface LocalSymbol {
  /** Full `LOCAL:NAME`. */
  symbol: string;
  name: string;
  type: string;
  currency: string;
  /** IANA name. */
  timezone: string;
  updatedAt: number;
  series: LocalSeries[];
}

export type DateOrder = 'auto' | 'ymd' | 'dmy' | 'mdy';
export type DecimalMark = 'auto' | 'dot' | 'comma';

/**
 * CSV fields a header can be assigned to; each is the `<key>Column` query parameter. `clock` is a
 * time of day kept in a column beside the dates.
 */
export const COLUMN_KEYS = [
  'time',
  'clock',
  'open',
  'high',
  'low',
  'close',
  'adjClose',
  'volume',
] as const;
export type ColumnKey = (typeof COLUMN_KEYS)[number];

/** Query parameters of an import; what is left out takes the server's default. */
export type ImportParams = {
  interval: string;
  timezone?: string;
  name?: string;
  type?: string;
  currency?: string;
  dateOrder?: DateOrder;
  decimal?: DecimalMark;
} & Partial<Record<`${ColumnKey}Column`, string>>;

export interface ImportRowError {
  line: number;
  message: string;
}

export interface SampleBar {
  t: number;
  o: number;
  h: number;
  l: number;
  c: number;
  v: number;
}

export interface ImportReport {
  symbol: string;
  interval: string;
  dryRun: boolean;
  headers: string[];
  /** Field -> header it was read from. */
  columns: Record<string, string>;
  rows: number;
  bars: number;
  duplicates: number;
  rejected: number;
  /** The first 20 rejected rows. */
  errors: ImportRowError[];
  from: number | null;
  to: number | null;
  /** The first 5 bars. */
  sample: SampleBar[];
}

const symbolPath = (symbol: string): string => `/local/symbols/${encodeURIComponent(symbol)}`;

export async function listLocalSymbols(): Promise<LocalSymbol[]> {
  const body = await requestJson<unknown>('GET', '/local/symbols');
  if (!Array.isArray(body)) throw new ApiError('Invalid response: expected a list', 0);
  return body as LocalSymbol[];
}

/** Send `file` as CSV. With `dryRun` nothing is written: the answer is the preview. */
export function importBars(
  symbol: string,
  file: Blob,
  params: ImportParams,
  dryRun: boolean,
): Promise<ImportReport> {
  return requestJson<ImportReport>('POST', `${symbolPath(symbol)}/bars`, undefined, {
    query: { ...params, dryRun },
    // Browsers label CSV files inconsistently (or not at all): the API wants text/csv.
    rawBody: new Blob([file], { type: 'text/csv' }),
  });
}

/** Delete an imported symbol with all its series. */
export function deleteLocalSymbol(symbol: string): Promise<void> {
  return requestJson<void>('DELETE', symbolPath(symbol));
}

/**
 * The file's headers when the server could not map it (422 with `headers`), else null. A refusal
 * without columns to pick from (an empty file, an unknown time zone) is not a mapping problem.
 */
export function unmappedHeaders(err: unknown): string[] | null {
  if (!(err instanceof ApiError) || err.status !== 422) return null;
  const headers = (err.body as { headers?: unknown } | null | undefined)?.headers;
  if (!Array.isArray(headers) || !headers.every((h) => typeof h === 'string')) return null;
  return headers.length ? headers : null;
}
