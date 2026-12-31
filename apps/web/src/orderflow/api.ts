/** Order flow types and REST calls (docs/design/order-flow.md). */
import { requestJson } from '../api/client';
import type { ConfigField } from '../api/provider';

export type FlowChannel = 'book' | 'trades' | 'bars';
export type VenueState = 'live' | 'connecting' | 'stale' | 'unavailable' | 'off';

export interface VenueStatus {
  id: string;
  name: string;
  state: VenueState;
  pair: string | null;
  converted: boolean;
  reason?: string;
}

export interface FlowCapabilities {
  depth: boolean;
  trades: boolean;
}

export interface StatusFrame {
  type: 'status';
  symbol: string;
  kind: 'crypto' | 'stock' | 'none';
  source: string | null;
  capabilities: FlowCapabilities;
  venues: VenueStatus[];
  reason?: 'no_source' | 'not_shared' | 'unsupported';
}

export type BookRow = [price: number, size: number, mask: number, full: 0 | 1];
export interface BestQuote {
  price: number;
  size: number;
  venue: string;
}

export interface BookFrame {
  type: 'book';
  symbol: string;
  t: number;
  step: number;
  steps: number[];
  venues: string[];
  bids: BookRow[];
  asks: BookRow[];
  best: { bid: BestQuote | null; ask: BestQuote | null };
  spread: { value: number; venue: string } | null;
  mid: number | null;
  imbalance: number | null;
  share: Record<string, number>;
}

export type FlowTrade = [timeMs: number, price: number, size: number, side: 1 | -1, venue: string];

export interface TradesFrame {
  type: 'trades';
  symbol: string;
  snapshot: boolean;
  trades: FlowTrade[];
}

export interface BarsFrame {
  type: 'bars';
  symbol: string;
  t: number;
  buy: Record<string, number>;
  sell: Record<string, number>;
  step: number;
  levels: [price: number, buy: number, sell: number][];
}

export interface ErrorFrame {
  type: 'error';
  code: string;
  message: string;
  symbol?: string;
  /** Seconds, with `slow_down`. */
  retryAfter?: number;
}

// ---------------------------------------------------------------------------
// REST

export interface FlowBars {
  symbol: string;
  interval: string;
  t: number[];
  buy: number[];
  sell: number[];
  coverage: number[];
  partial: (0 | 1)[];
  venues: string[];
  levels?: { step: number; rows: [price: number, buy: number, sell: number][][] };
  levelsFrom: number | null;
  capabilities: FlowCapabilities;
  /** The server is still filling history in: ask again soon. */
  pending?: boolean;
}

export interface FlowBarsQuery {
  symbol: string;
  interval: string;
  from?: number;
  to?: number;
  venues?: 'all' | 'binance';
  levels?: 0 | 1;
  step?: number;
}

export interface FlowVenueSetting {
  id: string;
  name: string;
  enabled: boolean;
  state: VenueState | null;
}

export interface FlowStorage {
  maxBytes: number;
  keepDays: number | null;
  record: string[];
  usedBytes: number;
  oldest: number | null;
  newest: number | null;
  symbols: {
    symbol: string;
    bytes: number;
    from: number;
    to: number;
    bytesPerDay: number | null;
  }[];
}

export interface FlowSettings {
  venues: FlowVenueSetting[];
  storage: FlowStorage;
}

export interface FlowSettingsPatch {
  venues?: Record<string, boolean>;
  maxBytes?: number;
  keepDays?: number | null;
  record?: string[];
}

export type FlowSourceId = 'databento' | 'ibkr' | 'schwab' | 'tradestation';

export interface FlowSource {
  id: FlowSourceId;
  name: string;
  description: string;
  capabilities: FlowCapabilities;
  fields: ConfigField[];
  login: null | {
    state: 'needed' | 'ok' | 'expiring' | 'expired';
    url: string | null;
    expiresAt: number | null;
  };
  configured: boolean;
  active: boolean;
  shared: boolean;
  tested: false;
  terms: string | null;
}

export interface FlowSources {
  active: string | null;
  sources: FlowSource[];
}

export interface FlowTestResult {
  ok: boolean;
  symbol: string;
  error?: string;
  code?: string;
}

const sourcePath = (id: string, action: string): string =>
  `/orderflow/sources/${encodeURIComponent(id)}/${action}`;

export const fetchFlowBars = (q: FlowBarsQuery, signal?: AbortSignal): Promise<FlowBars> =>
  requestJson<FlowBars>('GET', '/orderflow/bars', undefined, {
    query: { ...q },
    ...(signal ? { signal } : {}),
  });

export const fetchFlowSettings = (): Promise<FlowSettings> =>
  requestJson('GET', '/orderflow/settings');

export const saveFlowSettings = (patch: FlowSettingsPatch): Promise<unknown> =>
  requestJson('PUT', '/orderflow/settings', patch);

export const deleteFlowHistory = (): Promise<unknown> =>
  requestJson('DELETE', '/orderflow/history');

export const fetchFlowSources = (): Promise<FlowSources> =>
  requestJson('GET', '/orderflow/sources');

export const saveSourceConfig = (
  id: string,
  values: Record<string, string | null>,
  shared?: boolean,
): Promise<FlowSources> =>
  requestJson('PUT', sourcePath(id, 'config'), {
    values,
    ...(shared === undefined ? {} : { shared }),
  });

export const removeSourceConfig = (id: string): Promise<FlowSources> =>
  requestJson('DELETE', sourcePath(id, 'config'));

export const loginSource = (id: string, redirect: string): Promise<FlowSources> =>
  requestJson('POST', sourcePath(id, 'login'), { redirect });

export const testSource = (id: string): Promise<FlowTestResult> =>
  requestJson('POST', sourcePath(id, 'test'));

export const setActiveSource = (id: string | null): Promise<FlowSources> =>
  requestJson('PUT', '/orderflow/sources/active', { id });
