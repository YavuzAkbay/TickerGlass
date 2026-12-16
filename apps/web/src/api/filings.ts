/** `/filings/{symbol}` (SEC filing list) and `/filing-alerts` (new-filing alerts per symbol). */
import type { AlertNotify } from '@tickerglass/alerts';
import { requestJson } from './client';

export type FilingStatus = 'ok' | 'unsupported' | 'not_configured' | 'unknown';

/** Server-side form groups (`other` is everything unlisted). */
export type FilingGroup = 'periodic' | 'current' | 'ownership' | 'proxy' | 'offering' | 'other';

export interface Filing {
  accession: string;
  form: string;
  group: FilingGroup | string;
  /** Filing date, `YYYY-MM-DD`. */
  filed: string;
  accepted: string | null;
  report_date: string | null;
  description: string | null;
  /** 8-K item numbers, e.g. `["2.02", "9.01"]`. */
  items: string[] | null;
  /** Filing index page. */
  url: string | null;
  /** Primary document. */
  doc_url: string | null;
}

export interface FilingsResponse {
  symbol: string;
  status: FilingStatus;
  cik?: number | null;
  name?: string | null;
  stale?: boolean;
  updated_at?: string | number | null;
  filings?: Filing[];
}

export const FILINGS_LIMIT = 100;

export const filingsPath = (symbol: string): string => `/filings/${encodeURIComponent(symbol)}`;

export const getFilings = (
  symbol: string,
  limit = FILINGS_LIMIT,
  headers?: Record<string, string>,
) =>
  requestJson<FilingsResponse>('GET', filingsPath(symbol), undefined, {
    ...(headers ? { headers } : {}),
    query: { limit },
  });

/** One "new filing" alert per symbol and user. Key casing of the timestamps is tolerated both ways. */
export interface FilingAlert {
  id: string;
  symbol: string;
  groups: string[];
  notify: AlertNotify;
  active: boolean;
  createdAt?: string;
  updatedAt?: string;
  created_at?: string;
  updated_at?: string;
}

export interface FilingAlertIn {
  groups: string[];
  notify: AlertNotify;
  active?: boolean;
}

const seg = encodeURIComponent;

export const listFilingAlerts = (): Promise<FilingAlert[]> =>
  requestJson<{ alerts?: FilingAlert[] }>('GET', '/filing-alerts').then((r) =>
    Array.isArray(r?.alerts) ? r.alerts : [],
  );
export const putFilingAlert = (symbol: string, body: FilingAlertIn): Promise<FilingAlert> =>
  requestJson<FilingAlert>('PUT', `/filing-alerts/${seg(symbol)}`, body);
/** Edit an existing alert; rejects with a 404 ApiError when it is gone. */
export const patchFilingAlert = (
  symbol: string,
  body: Partial<FilingAlertIn>,
): Promise<FilingAlert> => requestJson<FilingAlert>('PATCH', `/filing-alerts/${seg(symbol)}`, body);
export const deleteFilingAlert = (symbol: string): Promise<void> =>
  requestJson<void>('DELETE', `/filing-alerts/${seg(symbol)}`);
