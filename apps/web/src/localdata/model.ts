/** Pure helpers of the "Imported data" settings block. */
import {
  COLUMN_KEYS,
  type ColumnKey,
  type DateOrder,
  type DecimalMark,
  type ImportParams,
  type LocalSymbol,
} from './api';

/** Upload cap of the API (docs/design/local-bars.md). */
export const MAX_UPLOAD_BYTES = 32 * 1024 * 1024;

/** API intervals a CSV can be imported as. */
export const IMPORT_INTERVALS = [
  '1m',
  '2m',
  '5m',
  '15m',
  '30m',
  '60m',
  '90m',
  '1d',
  '5d',
  '1wk',
  '1mo',
  '3mo',
] as const;

/** What the import form holds besides the file. */
export interface ImportForm {
  /** As typed, without or with the `LOCAL:` prefix. */
  symbol: string;
  interval: string;
  /** '' = the stored timezone, UTC for a new symbol. */
  timezone: string;
  dateOrder: DateOrder;
  decimal: DecimalMark;
  /** Header chosen per field; absent = auto-detect. */
  columns: Partial<Record<ColumnKey, string>>;
}

export const EMPTY_FORM: ImportForm = {
  symbol: '',
  interval: '1d',
  timezone: '',
  dateOrder: 'auto',
  decimal: 'auto',
  columns: {},
};

/**
 * Whether the stored timezone of `existing` stays: it has series other than the `interval` one
 * the import replaces, and the API refuses to give their bars another zone.
 */
export const keepsTimezone = (existing: LocalSymbol | undefined, interval: string): boolean =>
  !!existing?.series.some((s) => s.interval !== interval);

/**
 * Query parameters for `form`. For a symbol that exists, its name, type and currency are
 * sent along so that a re-import keeps them (the API would otherwise apply its defaults),
 * and its timezone when that cannot change.
 */
export function importParams(form: ImportForm, existing: LocalSymbol | undefined): ImportParams {
  const params: ImportParams = { interval: form.interval };
  if (existing) {
    params.name = existing.name;
    params.type = existing.type;
    params.currency = existing.currency;
  }
  const timezone = keepsTimezone(existing, form.interval) ? existing?.timezone : form.timezone;
  if (timezone) params.timezone = timezone;
  if (form.dateOrder !== 'auto') params.dateOrder = form.dateOrder;
  if (form.decimal !== 'auto') params.decimal = form.decimal;
  for (const key of COLUMN_KEYS) {
    const header = form.columns[key];
    if (header) params[`${key}Column`] = header;
  }
  return params;
}

/** The stored series an import of `interval` would replace, if any. */
export const replacedSeries = (existing: LocalSymbol | undefined, interval: string) =>
  existing?.series.find((s) => s.interval === interval);

/** Every IANA zone the browser knows, with UTC first. */
export function timezones(): string[] {
  return ['UTC', ...Intl.supportedValuesOf('timeZone').filter((z) => z !== 'UTC')];
}

const isIntradayName = (interval: string): boolean => /^\d+[mh]$/.test(interval);

/**
 * A bar time as its date in `timezone` (`YYYY-MM-DD`), with the clock time for intraday
 * intervals. A zone this browser does not know is shown in UTC.
 */
export function formatBarTime(seconds: number, timezone: string, interval: string): string {
  const options: Intl.DateTimeFormatOptions = {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  };
  let format: Intl.DateTimeFormat;
  try {
    format = new Intl.DateTimeFormat('en-US', { ...options, timeZone: timezone });
  } catch (err) {
    if (!(err instanceof RangeError)) throw err;
    format = new Intl.DateTimeFormat('en-US', { ...options, timeZone: 'UTC' });
  }
  const parts: Partial<Record<Intl.DateTimeFormatPartTypes, string>> = {};
  for (const p of format.formatToParts(seconds * 1000)) parts[p.type] = p.value;
  const date = `${parts.year}-${parts.month}-${parts.day}`;
  return isIntradayName(interval) ? `${date} ${parts.hour}:${parts.minute}` : date;
}
