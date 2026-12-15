/** Daily closes of the symbols behind the correlation matrix; loads only while `enabled`. */
import type { DailyClose } from '@tickerglass/portfolio';
import { useEffect, useState } from 'react';
import { runPool } from './barsPlan';
import { fetchDailyCloses } from './dailyFeed';

/** Daily bars to ask for: a bit over a year of trading days, enough for every lookback. */
export const CORR_BARS = 400;
/** Results are reused for this long (the closes cache behind them expires about as fast). */
const TTL_MS = 5 * 60_000;

export interface CorrelationCloses {
  /** A load is running (`closes` may still hold the previous symbol set meanwhile). */
  loading: boolean;
  closes: Record<string, DailyClose[]>;
  /** Symbols whose history could not be loaded. */
  failed: string[];
}

interface Done {
  key: string;
  at: number;
  closes: Record<string, DailyClose[]>;
  failed: string[];
}

/** Last result per symbol set, so closing and reopening the section does not reload. */
const results = new Map<string, Done>();
const fresh = (d: Done | undefined): d is Done => !!d && Date.now() - d.at < TTL_MS;

/** Order-independent identity of a symbol set. */
export const setKey = (symbols: readonly string[]): string => [...symbols].sort().join('|');

export function useCorrelationCloses(
  symbols: readonly string[],
  enabled: boolean,
  fetchCloses: typeof fetchDailyCloses = fetchDailyCloses,
): CorrelationCloses {
  const key = setKey(symbols);
  const active = enabled && symbols.length >= 2;
  const [done, setDone] = useState<Done | null>(null);
  const cached = results.get(key);
  const hit = fresh(cached) ? cached : null;
  useEffect(() => {
    if (!active || fresh(results.get(key))) return;
    const ac = new AbortController();
    const closes: Record<string, DailyClose[]> = {};
    const failed: string[] = [];
    runPool(
      key.split('|'),
      async (symbol) => {
        try {
          const series = await fetchCloses(symbol, CORR_BARS);
          ac.signal.throwIfAborted();
          closes[symbol] = series;
        } catch (e) {
          if (ac.signal.aborted) throw e;
          failed.push(symbol);
        }
      },
      ac.signal,
    )
      .then(() => {
        const d = { key, at: Date.now(), closes, failed };
        results.set(key, d);
        setDone(d);
      })
      .catch(() => {
        // Aborted by a newer symbol set or unmount: nothing to show.
      });
    return () => ac.abort();
  }, [key, active, fetchCloses]);
  // Own result first; while a changed set loads, keep showing the previous one.
  const shown = hit ?? done;
  return {
    loading: active && !hit && done?.key !== key,
    closes: shown?.closes ?? {},
    failed: shown?.key === key ? shown.failed : [],
  };
}
