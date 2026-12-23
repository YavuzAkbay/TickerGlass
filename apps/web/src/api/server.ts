/** Server maintenance endpoints (Settings → Server, docs/self-hosting.md). */

import { requestJson } from './client';

export interface ServerStatus {
  version: string;
  /** Admin fields (here to `counts`) are omitted for non-admin users. */
  uptimeSeconds?: number | null;
  provider: {
    id: string | null;
    name: string | null;
    configured: boolean;
    cacheSource: string;
  };
  alertsService?: {
    online: boolean;
    version?: string;
    startedAt?: string;
    lastError?: string | null;
  };
  database?: { kind: string; sizeBytes: number | null };
  counts?: Record<string, number>;
  /** Admin; absent on older APIs. */
  backup?: {
    enabled: boolean;
    lastStatus: 'running' | 'ok' | 'partial' | 'failed' | null;
    lastAt: string | null;
    pending: unknown;
  };
  auth: { enabled: boolean; /** Absent on older APIs (password only). */ methods?: string[] };
}

export function fetchServerStatus(): Promise<ServerStatus> {
  return requestJson('GET', '/server/status');
}

export interface ArchiveSeries {
  /** Cache source the bars came from: provider id, plus its feed or exchange. */
  source: string;
  symbol: string;
  interval: string;
  prepost: boolean;
  bars: number;
  /** First and last bar, unix seconds. */
  from: number;
  to: number;
}

/** The local history archive (admin only). */
export interface ArchiveStatus {
  enabled: boolean;
  rows: number;
  maxRows: number;
  full: boolean;
  series: ArchiveSeries[];
  /** Just switched on: the bars already cached are being copied in. */
  copying?: boolean;
}

export function fetchArchive(): Promise<ArchiveStatus> {
  return requestJson('GET', '/server/archive');
}

/** Switch the archive on or off, or set its limit; takes effect at once. */
export function saveArchive(change: {
  enabled?: boolean;
  maxRows?: number;
}): Promise<ArchiveStatus> {
  return requestJson('PUT', '/server/archive', change);
}

/** Delete the archived bars matching every given filter; without any, the whole archive. */
export function deleteArchive(
  filter: { source?: string; symbol?: string; interval?: string } = {},
): Promise<{ deleted: number }> {
  return requestJson('DELETE', '/server/archive', undefined, { query: filter });
}

/** Wipe cached market data (bars DB rows + in-memory caches); user data is untouched. */
export function clearMarketCache(): Promise<{ cleared: boolean }> {
  return requestJson('POST', '/server/cache/clear');
}
