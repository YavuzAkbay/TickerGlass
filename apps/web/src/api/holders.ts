/** `/holders/{symbol}` (SEC 13F institutional holders). Values are dollars, periods ISO dates. */
import { requestJson } from './client';

export type HoldersStatus =
  'ok' | 'unsupported' | 'not_configured' | 'disabled' | 'no_data' | 'unmapped' | 'unknown';

export type HolderChange = 'new' | 'added' | 'reduced' | 'unchanged';

export interface Holder {
  cik: number;
  name: string;
  shares: number;
  value: number;
  prev_shares: number | null;
  /** Shares minus previous shares (null when there is no previous quarter). */
  change: number | null;
  /** Null for new positions. */
  change_pct: number | null;
  status: HolderChange;
}

export interface ClosedHolder {
  cik: number;
  name: string;
  prev_shares: number;
}

export interface HoldersSummary {
  holders: number;
  holders_prev: number | null;
  shares: number;
  shares_prev: number | null;
  value: number;
  new: number;
  closed: number;
  increased: number;
  decreased: number;
}

export interface HoldersResponse {
  symbol: string;
  status: HoldersStatus;
  cusip?: string | null;
  /** `name` = matched by issuer name only; `ambiguous` = several share classes, class unknown. */
  cusip_source?: '13g' | 'name' | 'manual' | 'ambiguous' | null;
  issuer?: string | null;
  period?: string | null;
  prev_period?: string | null;
  summary?: HoldersSummary | null;
  holders?: Holder[];
  closed?: ClosedHolder[];
}

export const HOLDERS_LIMIT = 50;

export const holdersPath = (symbol: string): string => `/holders/${encodeURIComponent(symbol)}`;

export const getHolders = (
  symbol: string,
  limit = HOLDERS_LIMIT,
  headers?: Record<string, string>,
) =>
  requestJson<HoldersResponse>('GET', holdersPath(symbol), undefined, {
    ...(headers ? { headers } : {}),
    query: { limit },
  });
