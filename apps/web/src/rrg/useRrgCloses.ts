/** Daily closes of the RRG's members and benchmark; loads only while `enabled`. */
import type { DailyClose } from '@tickerglass/portfolio';
import { useEffect, useState } from 'react';
import { runPool } from '../portfolio/barsPlan';
import { fetchDailyCloses } from '../portfolio/dailyFeed';

/** Daily bars asked for: about 2.4 years, 120 weeks. */
export const RRG_BARS = 600;

export interface RrgCloses {
  /** A load for the current symbols is running. */
  loading: boolean;
  closes: Record<string, DailyClose[]>;
  /** Symbols whose history could not be loaded. */
  failed: string[];
  retry: () => void;
}

interface Done {
  key: string;
  closes: Record<string, DailyClose[]>;
  failed: string[];
}

export const symbolsKey = (symbols: readonly string[]): string => [...new Set(symbols)].join('|');

export function useRrgCloses(
  symbols: readonly string[],
  enabled: boolean,
  fetchCloses: typeof fetchDailyCloses = fetchDailyCloses,
): RrgCloses {
  const key = symbolsKey(symbols);
  const active = enabled && key !== '';
  const [done, setDone] = useState<Done | null>(null);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!active) return;
    const ac = new AbortController();
    const closes: Record<string, DailyClose[]> = {};
    const failed: string[] = [];
    runPool(
      key.split('|'),
      async (symbol) => {
        try {
          const series = await fetchCloses(symbol, RRG_BARS);
          ac.signal.throwIfAborted();
          closes[symbol] = series;
        } catch (e) {
          if (ac.signal.aborted) throw e;
          failed.push(symbol);
        }
      },
      ac.signal,
    )
      .then(() => setDone({ key, closes, failed }))
      .catch(() => {
        // Aborted by a control change or unmount: nothing to show.
      });
    return () => ac.abort();
  }, [key, active, attempt, fetchCloses]);
  const own = done?.key === key;
  return {
    loading: active && !own,
    // Another symbol set's closes are never shown for this one.
    closes: own ? done.closes : {},
    failed: own ? done.failed : [],
    retry: () => {
      setDone(null);
      setAttempt((n) => n + 1);
    },
  };
}
