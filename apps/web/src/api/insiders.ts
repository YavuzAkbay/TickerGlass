/** `/insiders/{symbol}` (SEC Form 4 trades) and the admin `/sec/config`. Times are unix seconds. */
import { requestJson } from './client';

export type InsiderStatus = 'ok' | 'unsupported' | 'not_configured' | 'unknown';

export interface InsiderTrade {
  accession: string;
  /** Filing date, `YYYY-MM-DD`. */
  filed: string;
  /** Trade date, `YYYY-MM-DD`. */
  date: string;
  /** Trade date 00:00 UTC. */
  t: number;
  owner: string;
  role: string | null;
  /** Form 4 transaction code (P, S, A, M, F, G, ...). */
  code: string;
  acquired: boolean;
  shares: number | null;
  price: number | null;
  value: number | null;
  owned_after: number | null;
  derivative: boolean;
  /** Filing index page. */
  url: string | null;
}

/** Open-market (codes P / S, non-derivative) totals of the last `days` days. */
export interface InsiderSummary {
  days: number;
  buys: number;
  sells: number;
  buy_shares: number;
  sell_shares: number;
  buy_value: number;
  sell_value: number;
  net_value: number;
  buyers: number;
  /** Distinct sellers. */
  sellers: number;
}

export interface InsidersResponse {
  symbol: string;
  status: InsiderStatus;
  cik?: number | null;
  name?: string | null;
  stale?: boolean;
  updated_at?: string | number | null;
  trades?: InsiderTrade[];
  summary?: InsiderSummary | null;
}

export const insidersPath = (symbol: string): string => `/insiders/${encodeURIComponent(symbol)}`;

/** Admin status of the 13F holders data set (`/sec/config`). */
export interface HoldersConfig {
  enabled: boolean;
  /** Latest report period, `YYYY-MM-DD`. */
  period: string | null;
  prevPeriod: string | null;
  /** Name of the ingested SEC data-set window. */
  window: string | null;
  ingestedAt: string | null;
  filers: number | null;
  securities: number | null;
  running: boolean;
  error: string | null;
}

/** Screener insider fields: the opt-in sweep of 90-day insider activity. */
export interface ScreenerInsidersConfig {
  enabled: boolean;
  /** Stocks the sweep covers. */
  symbols: number;
  swept: number;
  pending: number;
  lastRunAt: string | null;
  running: boolean;
  error: string | null;
}

export interface SecConfig {
  userAgent: string | null;
  source: 'env' | 'app' | 'none';
  configured: boolean;
  /** `SEC_USER_AGENT` is set in the environment: it cannot be changed here. */
  locked: boolean;
  holders?: HoldersConfig;
  screenerInsiders?: ScreenerInsidersConfig;
}

export const getSecConfig = (): Promise<SecConfig> => requestJson<SecConfig>('GET', '/sec/config');

/** Partial update: omitted keys stay. `userAgent: null` (or empty) clears the saved value. */
export interface SecConfigPatch {
  userAgent?: string | null;
  holders?: boolean;
  screenerInsiders?: boolean;
}

export const putSecConfig = (patch: SecConfigPatch | string | null): Promise<SecConfig> =>
  requestJson<SecConfig>(
    'PUT',
    '/sec/config',
    typeof patch === 'string' || patch === null ? { userAgent: patch } : patch,
  );

/** Admin: download and ingest the newest 13F data set now (202; 409 when disabled / running). */
export const startHoldersIngest = (): Promise<{ started: boolean }> =>
  requestJson<{ started: boolean }>('POST', '/sec/holders/ingest');

/** Admin: run the insider sweep now (202; 409 when disabled / not configured / running). */
export const startInsiderSweep = (): Promise<{ started: boolean }> =>
  requestJson<{ started: boolean }>('POST', '/sec/insiders/sweep');
