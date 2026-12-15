import type { BarColumns } from '@tickerglass/engine';
import { useEffect, useState } from 'react';
import { feed } from '../chart/feed';
import { barsNeeded, findDay, type DayRange } from './dayRange';

const DAY = { unit: 'day', count: 1 } as const;
const TTL_MS = 5 * 60_000;
const cache = new Map<string, { limit: number; at: number; promise: Promise<BarColumns> }>();

/** Daily bars of `symbol` reaching back `limit` sessions; cached for 5 minutes. */
function dailyBars(symbol: string, limit: number): Promise<BarColumns> {
  const now = Date.now();
  const hit = cache.get(symbol);
  if (hit && now - hit.at < TTL_MS && hit.limit >= limit) return hit.promise;
  const promise = feed.getBars({ symbol, interval: DAY, limit }).then((r) => r.bars);
  const entry = { limit, at: now, promise };
  cache.set(symbol, entry);
  promise.catch(() => {
    if (cache.get(symbol) === entry) cache.delete(symbol);
  });
  return promise;
}

/** `symbol`'s range on `date` (`YYYY-MM-DD`), or null when unknown. Never throws. */
export async function fetchDayRange(symbol: string, date: string): Promise<DayRange | null> {
  const limit = barsNeeded(date);
  if (!symbol || limit === null) return null;
  try {
    return findDay(await dailyBars(symbol, limit), date);
  } catch {
    return null;
  }
}

/** The daily bar of `symbol` on `date`, fetched after a short pause; null while unknown. */
export function useDayRange(symbol: string | null, date: string | null): DayRange | null {
  const [range, setRange] = useState<{ key: string; r: DayRange | null } | null>(null);
  const key = symbol && date ? `${symbol}|${date}` : null;
  useEffect(() => {
    if (!symbol || !date) return;
    let live = true;
    const id = setTimeout(() => {
      void fetchDayRange(symbol, date).then((r) => {
        if (live) setRange({ key: `${symbol}|${date}`, r });
      });
    }, 250);
    return () => {
      live = false;
      clearTimeout(id);
    };
  }, [symbol, date]);
  return key && range?.key === key ? range.r : null;
}
