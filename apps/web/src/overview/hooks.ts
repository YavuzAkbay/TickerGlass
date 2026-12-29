import { useCallback, useEffect, useRef, useState } from 'react';
import { errorMessage } from '../api/client';
import { scan } from '../screener/server/api';
import type { ScanResponse } from '../screener/server/types';
import { getBreadthBars, getBreadthUniverses } from './api';
import {
  HEATMAP_TOP,
  type BreadthPayload,
  type OverviewUniverse,
  type Sector,
  type SeriesBars,
} from './model';
import { sectorFilter } from './movers';
import { HEATMAP_SCAN_FIELDS } from '../heatmap/ScreenerHeatmap';

const isAbort = (e: unknown) => e instanceof DOMException && e.name === 'AbortError';

export interface Loaded<T> {
  data: T | null;
  error: string | null;
  loading: boolean;
  retry: () => void;
}

interface Settled<T> {
  key: string;
  data?: T;
  error?: string;
}

/** Full request key: the caller's key plus the retry counter (null key = nothing to load). */
export const loadKey = (key: string | null, nonce: number): string | null =>
  key === null ? null : `${key}|${nonce}`;

/** What to show for request `full` given the last settled answer: an answer of another key is stale. */
export function loadState<T>(
  res: Settled<T> | null,
  full: string | null,
): Pick<Loaded<T>, 'data' | 'error' | 'loading'> {
  const cur = res && res.key === full ? res : null;
  return { data: cur?.data ?? null, error: cur?.error ?? null, loading: full !== null && !cur };
}

/** Runs `load` once per `key` (and per retry); a stale answer is dropped. */
export function useLoad<T>(
  key: string | null,
  load: (signal: AbortSignal) => Promise<T>,
): Loaded<T> {
  const [nonce, setNonce] = useState(0);
  const [res, setRes] = useState<Settled<T> | null>(null);
  const loadRef = useRef(load);
  useEffect(() => {
    loadRef.current = load;
  });
  const full = loadKey(key, nonce);
  useEffect(() => {
    if (full === null) return;
    const ctrl = new AbortController();
    loadRef.current(ctrl.signal).then(
      (data) => setRes({ key: full, data }),
      (e: unknown) => {
        if (!isAbort(e)) setRes({ key: full, error: errorMessage(e) });
      },
    );
    return () => ctrl.abort();
  }, [full]);
  return {
    ...loadState(res, full),
    retry: useCallback(() => setNonce((n) => n + 1), []),
  };
}

/** The stored breadth universes (empty list before the first screener run). */
export function useBreadthUniverses(): Loaded<BreadthPayload> {
  return useLoad('breadth', () => getBreadthUniverses());
}

/** Daily bars of several breadth series by metric (`symbols` is metric -> `BREADTH:` symbol). */
export function useBreadthSeries(
  symbols: Readonly<Record<string, string>>,
): Loaded<Record<string, SeriesBars>> {
  const key = Object.values(symbols).join(',');
  return useLoad(key ? `series:${key}` : null, async () => {
    const entries = await Promise.all(
      Object.entries(symbols).map(
        async ([metric, symbol]) => [metric, await getBreadthBars(symbol)] as const,
      ),
    );
    return Object.fromEntries(entries);
  });
}

/** The heatmap's members: the top of the universe by market cap with the snapshot fields. */
export function useHeatmapScan(
  universe: OverviewUniverse,
  enabled: boolean,
  asOf: string | null,
  sector: Sector | null,
) {
  const key = enabled ? `scan:${universe.id}:${sector?.symbol ?? ''}:${asOf ?? ''}` : null;
  return useLoad<ScanResponse>(key, (signal) =>
    scan(
      {
        universe: universe.scan,
        filter: sector ? sectorFilter(sector) : null,
        sort: { field: 'mcap', dir: 'desc' },
        limit: HEATMAP_TOP,
        offset: 0,
        fields: [...HEATMAP_SCAN_FIELDS],
      },
      { signal },
    ),
  );
}
