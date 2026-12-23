/** Typed calls for the read-only broker sync endpoints (docs/design/roadmap-v4.md, D5c). */
import { requestJson, type RequestOptions } from './client';

type Opts = Pick<RequestOptions, 'signal'>;
const seg = encodeURIComponent;

export type BrokerKind = 'alpaca' | 'ibkr';

export interface SyncResult {
  /** Batch id to undo with; null for a dry run or when nothing was created. */
  batch: string | null;
  created: number;
  skipped: number;
  /** Rows the broker returned that cannot be imported, counted by reason. */
  unsupported: Record<string, number>;
  fetched: number;
  dryRun: boolean;
  /** True when the broker had more history than one sync takes; sync again. */
  truncated?: boolean;
}

export interface BrokerConnection {
  id: string;
  portfolioId: string;
  broker: BrokerKind;
  label: string;
  config: { paper?: boolean; queryId?: string };
  /** Last characters of the stored secret; the secret itself is never returned. */
  secretHint: string | null;
  autoSync: boolean;
  lastSyncAt: string | null;
  lastStatus: 'ok' | 'error' | null;
  lastError: string | null;
  lastResult: SyncResult | null;
  needsCredentials: boolean;
  createdAt: string;
  updatedAt: string;
}

export type BrokerCredentials = { keyId: string; secretKey: string } | { token: string };

export interface BrokerCreate {
  broker: BrokerKind;
  label: string;
  config: { paper?: boolean; queryId?: string };
  credentials: BrokerCredentials;
  autoSync?: boolean;
}

export interface BrokerPatch {
  label?: string;
  autoSync?: boolean;
  config?: { paper?: boolean; queryId?: string };
  credentials?: BrokerCredentials;
}

const base = (portfolioId: string) => `/portfolios/${seg(portfolioId)}/brokers`;

export interface BrokerList {
  connections: BrokerConnection[];
  /** Server auto-sync interval in hours; 0 = auto sync is off on this server. */
  autoSyncHours: number;
}

/** Errors reject with an `ApiError` whose message is the server's `detail`. */
export const listBrokers = (portfolioId: string, o?: Opts) =>
  requestJson<BrokerList>('GET', base(portfolioId), undefined, o);
export const createBroker = (portfolioId: string, body: BrokerCreate, o?: Opts) =>
  requestJson<BrokerConnection>('POST', base(portfolioId), body, o);
export const updateBroker = (portfolioId: string, id: string, body: BrokerPatch, o?: Opts) =>
  requestJson<BrokerConnection>('PATCH', `${base(portfolioId)}/${seg(id)}`, body, o);
export const deleteBroker = (portfolioId: string, id: string, o?: Opts) =>
  requestJson<void>('DELETE', `${base(portfolioId)}/${seg(id)}`, undefined, o);
/** `dryRun` only counts. 409 = a sync is already running, 429 = too soon, 502 = broker error. */
export const syncBroker = (portfolioId: string, id: string, dryRun = false, o?: Opts) =>
  requestJson<SyncResult>('POST', `${base(portfolioId)}/${seg(id)}/sync`, { dryRun }, o);
