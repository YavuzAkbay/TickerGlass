/** Number formats and the plain sentences of the order book. */
import type { StatusFrame, VenueStatus } from './api';

const cache = new Map<string, Intl.NumberFormat>();
function nf(min: number, max: number): Intl.NumberFormat {
  const key = `${min}:${max}`;
  let f = cache.get(key);
  if (!f) {
    f = new Intl.NumberFormat('en-US', {
      minimumFractionDigits: min,
      maximumFractionDigits: max,
    });
    cache.set(key, f);
  }
  return f;
}

/** Decimal places of a price grouping (0.05 → 2, 2.5 → 1, 10 → 0). */
export function decimalsOf(step: number): number {
  for (let d = 0; d < 10; d++) {
    const x = step * 10 ** d;
    if (Math.abs(x - Math.round(x)) < 1e-7 * Math.max(1, x)) return d;
  }
  return 10;
}

export const fmtRowPrice = (price: number, step: number): string => {
  const d = decimalsOf(step);
  return nf(d, d).format(price);
};

/** An exchange's own price, which may be finer than the grouping. */
export function fmtPrice(price: number): string {
  const a = Math.abs(price);
  return nf(2, a >= 1000 ? 2 : a >= 1 ? 4 : 8).format(price);
}

/** A gap between two prices: two figures are enough below 1. */
export function fmtSpread(value: number): string {
  if (Math.abs(value) >= 1) return fmtPrice(value);
  const digits = value ? Math.min(8, Math.max(2, 1 - Math.floor(Math.log10(Math.abs(value))))) : 2;
  return new Intl.NumberFormat('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: digits,
  }).format(value);
}

export function fmtSize(size: number): string {
  if (size >= 1_000_000) return `${nf(0, 2).format(size / 1_000_000)}M`;
  if (size >= 10_000) return `${nf(0, 1).format(size / 1000)}K`;
  if (size >= 100) return nf(0, 1).format(size);
  if (size >= 1) return nf(3, 3).format(size);
  if (size >= 0.0001 || size === 0) return nf(4, 4).format(size);
  return '<0.0001';
}

const timeFmts = new Map<string | undefined, Intl.DateTimeFormat>();
/** `timeZone`: an IANA zone, undefined for the browser's. */
export function fmtTime(ms: number, timeZone?: string): string {
  let f = timeFmts.get(timeZone);
  if (!f) {
    f = new Intl.DateTimeFormat('en-GB', {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23',
      ...(timeZone ? { timeZone } : {}),
    });
    timeFmts.set(timeZone, f);
  }
  return f.format(ms);
}

/** "Binance, Coinbase and Kraken". */
export function joinNames(names: readonly string[]): string {
  if (names.length < 2) return names[0] ?? '';
  return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}

export interface Dropped {
  names: string;
  count: number;
  /** 'offline' can come back by itself; 'unavailable' will not. */
  how: 'offline' | 'unavailable';
  live: number;
  total: number;
}

/** Exchanges missing from the totals, or null while all that are switched on are live. */
export function droppedVenues(venues: readonly VenueStatus[]): Dropped | null {
  const on = venues.filter((v) => v.state !== 'off');
  const live = on.filter((v) => v.state === 'live').length;
  // An exchange still connecting has not dropped.
  const out = on.filter((v) => v.state !== 'live' && v.state !== 'connecting');
  // Nothing live yet: the panel is still loading, or has its own message.
  if (!out.length || !live) return null;
  return {
    names: joinNames(out.map((v) => v.name)),
    count: out.length,
    how: out.every((v) => v.state === 'unavailable') ? 'unavailable' : 'offline',
    live,
    total: on.length,
  };
}

/** The quote currencies behind converted prices ("USDT and USDC"). */
export function convertedFrom(status: StatusFrame): string {
  const quotes = status.venues
    .filter((v) => v.converted && v.state === 'live' && v.pair)
    .map((v) => v.pair!.split('/')[1] ?? '')
    .filter(Boolean);
  return joinNames([...new Set(quotes)].sort().reverse());
}

/** The nearest 1, 2 or 5 times a power of ten. */
function nice(x: number): number {
  const p = 10 ** Math.floor(Math.log10(x));
  const m = x / p;
  return Number(((m < 1.5 ? 1 : m < 3.5 ? 2 : m < 7.5 ? 5 : 10) * p).toPrecision(1));
}

/** Trade size filters worth about 1,000 to 1,000,000 in the quote currency. */
export function sizeChoices(price: number | null, current: number): number[] {
  const out = new Set<number>(
    price && price > 0 ? [1000, 10_000, 100_000, 1_000_000].map((v) => nice(v / price)) : [],
  );
  if (current > 0) out.add(current);
  return [...out].sort((a, b) => a - b);
}
