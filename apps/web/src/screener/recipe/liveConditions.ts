/**
 * The live screener's conditions as cards: its filters are fixed bounds (cap, price, change,
 * volume), and only symbols with a live quote can be judged by the last three. Pure.
 */
import { applyLiveFilters, effectiveCap, type ScreenerFilters } from '../model';
import type { LiveQuote } from '../../quotes/types';
import type { CapKind, UniverseSymbol } from '../universe/types';
import { histogram, type Bounds } from './conditions';
import type { Parsed } from './parse';
import type { Histogram } from '../server/types';

export type LiveId = 'mcap' | 'last' | 'chg1d' | 'volume';

/** Card order, which is also the order "left" narrows in. */
export const LIVE_IDS: readonly LiveId[] = ['mcap', 'last', 'chg1d', 'volume'];

const KEYS = {
  last: ['priceMin', 'priceMax'],
  chg1d: ['chgMin', 'chgMax'],
  volume: ['volMin', 'volMax'],
} as const;

/** The cap filter is in billions; values here are plain dollars like the server's. */
const BILLION = 1e9;

export function liveBounds(f: ScreenerFilters, id: LiveId): Bounds {
  if (id === 'mcap') return { lo: f.capMin === null ? null : f.capMin * BILLION, hi: null };
  const [lo, hi] = KEYS[id];
  return { lo: f[lo], hi: f[hi] };
}

export function withLiveBounds(f: ScreenerFilters, id: LiveId, b: Bounds): ScreenerFilters {
  if (id === 'mcap') return { ...f, capMin: b.lo === null ? null : b.lo / BILLION };
  const [lo, hi] = KEYS[id];
  return { ...f, [lo]: b.lo, [hi]: b.hi };
}

export const activeLive = (f: ScreenerFilters): LiveId[] =>
  LIVE_IDS.filter((id) => {
    const b = liveBounds(f, id);
    return b.lo !== null || b.hi !== null;
  });

/** A typed condition as filters (its parse fields only offer ops the filters have). */
export function applyTyped(f: ScreenerFilters, c: Extract<Parsed, { ok: true }>): ScreenerFilters {
  const id = c.field as LiveId;
  const bounds: Bounds = Array.isArray(c.value)
    ? { lo: c.value[0], hi: c.value[1] }
    : c.op === '<' || c.op === '<='
      ? { lo: null, hi: c.value }
      : { lo: c.value, hi: null };
  return withLiveBounds(f, id, bounds);
}

const value = (
  id: LiveId,
  s: UniverseSymbol,
  q: LiveQuote | undefined,
  capKind: CapKind | null,
): number | null => {
  if (id === 'mcap') {
    const cap = effectiveCap(s, q, capKind);
    return cap === null ? null : cap * BILLION;
  }
  const v = id === 'last' ? q?.last : id === 'chg1d' ? q?.changePercent : q?.volume;
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
};

export function liveHistogram(
  id: LiveId,
  rows: readonly UniverseSymbol[],
  quotes: Record<string, LiveQuote | undefined>,
  capKind: CapKind | null,
): Histogram | null {
  const out: number[] = [];
  for (const s of rows) {
    const v = value(id, s, quotes[s.symbol], capKind);
    if (v !== null) out.push(v);
  }
  return histogram(out);
}

/** How many of the scanned symbols are left after each active card, in order. */
export function liveLeft(
  rows: UniverseSymbol[],
  quotes: Record<string, LiveQuote | undefined>,
  f: ScreenerFilters,
  capKind: CapKind | null,
): Partial<Record<LiveId, number>> {
  const out: Partial<Record<LiveId, number>> = {};
  let only: ScreenerFilters = {
    ...f,
    capMin: null,
    priceMin: null,
    priceMax: null,
    chgMin: null,
    chgMax: null,
    volMin: null,
    volMax: null,
  };
  for (const id of activeLive(f)) {
    only = withLiveBounds(only, id, liveBounds(f, id));
    out[id] = applyLiveFilters(rows, quotes, only, capKind).length;
  }
  return out;
}
