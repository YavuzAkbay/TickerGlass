/** Allocation of a valuation by holding, sector, industry, listing country, currency or asset class. */
import type { CashRow, ValuationRow } from '@tickerglass/portfolio';

export type Dimension = 'holding' | 'sector' | 'industry' | 'country' | 'currency' | 'assetClass';
export const DIMENSIONS: readonly Dimension[] = [
  'holding',
  'sector',
  'industry',
  'country',
  'currency',
  'assetClass',
];

/** Asset class keys, translated by the view as `portfolio.alloc.class.<key>`. */
export const ASSET_CLASSES = [
  'stock',
  'etf',
  'fund',
  'crypto',
  'currency',
  'futures',
  'index',
  'commodity',
  'other',
] as const;
export type AssetClass = (typeof ASSET_CLASSES)[number];

/** Country sentinels (every real country is an upper-case ISO 3166 alpha-2 code). */
export const COUNTRY_CRYPTO = 'crypto';
export const COUNTRY_OTHER = 'other';

export const UNCLASSIFIED = '__unclassified';
export const CASH = '__cash';
export const OTHER = '__other';

/** What is known about one symbol; every field may be missing. */
export interface Classification {
  name?: string | null;
  sector?: string | null;
  industry?: string | null;
  assetClass?: AssetClass | null;
  /** Provider type (EQUITY, ETF, CRYPTOCURRENCY, ...), used for the listing country. */
  type?: string | null;
}
export type Classify = (symbol: string) => Classification | undefined;

export interface Slice {
  /** Stable key: symbol, sector, ISO country code, currency, asset class key or a sentinel. */
  key: string;
  /** English fallback; the view translates sentinels, asset classes and countries by `key`. */
  label: string;
  /** Base-currency value. */
  value: number;
  /** Share of the allocated total, 0..1. */
  weight: number;
  symbols: string[];
}

export interface Allocation {
  slices: Slice[];
  total: number;
  /** Positions and cash rows left out because a price or FX rate is missing. */
  excluded: number;
  /** Short positions (negative value), not shown. */
  shorts: number;
  /** Cash groups whose net balance is negative (overdrawn), not shown. */
  negativeCash: number;
}

const SUFFIX_COUNTRY: Record<string, string> = {
  L: 'GB',
  IL: 'GB',
  DE: 'DE',
  F: 'DE',
  PA: 'FR',
  AS: 'NL',
  MI: 'IT',
  MC: 'ES',
  SW: 'CH',
  TO: 'CA',
  V: 'CA',
  NE: 'CA',
  AX: 'AU',
  NZ: 'NZ',
  HK: 'HK',
  T: 'JP',
  KS: 'KR',
  KQ: 'KR',
  NS: 'IN',
  BO: 'IN',
  SS: 'CN',
  SZ: 'CN',
  TW: 'TW',
  TWO: 'TW',
  SI: 'SG',
  IS: 'TR',
  ST: 'SE',
  OL: 'NO',
  CO: 'DK',
  HE: 'FI',
  BR: 'BE',
  LS: 'PT',
  VI: 'AT',
  SA: 'BR',
  MX: 'MX',
  JO: 'ZA',
  TA: 'IL',
  WA: 'PL',
  AT: 'GR',
  IR: 'IE',
  SR: 'SA',
  BK: 'TH',
  JK: 'ID',
  KL: 'MY',
};

const LISTED_TYPES = ['EQUITY', 'STOCK', 'ETF', 'MUTUALFUND', 'FUND'];

/**
 * Country where the symbol is listed: an upper-case ISO 3166 alpha-2 code, `COUNTRY_CRYPTO`,
 * `COUNTRY_OTHER`, or null when it cannot be told.
 *
 * Symbols that are unambiguous by shape (`-USD` pairs, `=X`, `=F`, `^INDEX`) are answered without
 * the provider type. Anything else needs a known stock/ETF/fund type, so a symbol whose metadata
 * has not loaded (or does not exist) stays unclassified instead of being guessed as US.
 *
 * Suffixes are ambiguous: `.L`, `.V`, `.F`, `.T` are exchanges (London, TSX Venture, Frankfurt,
 * Tokyo) but a single letter can also be a share class (`BRK.B`, `BF.A`). Only L, V, F and T are
 * read as exchanges, and `.T` only after a Tokyo-style code (4 digits, or 3 digits and a letter);
 * every other single letter is a share class of a US listing.
 */
export function listingCountry(symbol: string, type?: string | null): string | null {
  const s = symbol.trim().toUpperCase();
  const ty = type?.trim().toUpperCase() ?? '';
  if (/-(USD|USDT|EUR|GBP|BTC)$/.test(s)) return COUNTRY_CRYPTO;
  if (s.endsWith('=X') || s.endsWith('=F') || s.startsWith('^')) return COUNTRY_OTHER;
  if (ty.includes('CRYPTO')) return COUNTRY_CRYPTO;
  if (ty === 'CURRENCY' || ty === 'FUTURE' || ty === 'INDEX') return COUNTRY_OTHER;
  if (!LISTED_TYPES.includes(ty)) return null;
  const dot = s.lastIndexOf('.');
  if (dot <= 0) return 'US';
  const base = s.slice(0, dot);
  const suffix = s.slice(dot + 1);
  if (suffix === 'T' && !/^(\d{4}|\d{3}[A-Z])$/.test(base)) return 'US';
  return SUFFIX_COUNTRY[suffix] ?? (suffix.length === 1 ? 'US' : null);
}

interface Item {
  symbol: string | null;
  value: number;
  currency: string;
}

function label(key: string): string {
  if (key === UNCLASSIFIED) return 'Unclassified';
  if (key === CASH) return 'Cash';
  return key;
}

function keyOf(dim: Dimension, it: Item, classify: Classify): string {
  if (it.symbol === null) return dim === 'currency' ? it.currency : CASH;
  const c = classify(it.symbol);
  const clean = (v: string | null | undefined) => (v && v.trim() ? v.trim() : UNCLASSIFIED);
  switch (dim) {
    case 'holding':
      return it.symbol;
    case 'sector':
      return clean(c?.sector);
    case 'industry':
      return clean(c?.industry);
    case 'assetClass':
      return clean(c?.assetClass);
    case 'currency':
      return it.currency;
    case 'country':
      return clean(listingCountry(it.symbol, c?.type));
  }
}

interface Collected {
  items: Item[];
  excluded: number;
  shorts: number;
  negativeCash: number;
}

/**
 * Positive-valued items of the portfolio and what was left out. Positions with a missing price or
 * rate are counted in `excluded`, short positions in `shorts`. Cash is netted (negative balances
 * reduce it): into one item, or one per currency when `cashByCurrency`; a net balance of zero or
 * less is left out and counted in `negativeCash` when below zero.
 */
function collect(
  rows: readonly ValuationRow[],
  cash: readonly CashRow[],
  includeCash: boolean,
  cashByCurrency: boolean,
): Collected {
  const out: Collected = { items: [], excluded: 0, shorts: 0, negativeCash: 0 };
  for (const r of rows) {
    if (r.priceMissing || r.fxMissing || r.marketValueBase === null) {
      out.excluded++;
      continue;
    }
    if (r.marketValueBase < 0) out.shorts++;
    else if (r.marketValueBase > 0)
      out.items.push({ symbol: r.symbol, value: r.marketValueBase, currency: r.currency });
  }
  if (includeCash) {
    const net = new Map<string, number>();
    for (const c of cash) {
      if (c.fxMissing || c.valueBase === null) {
        out.excluded++;
        continue;
      }
      const k = cashByCurrency ? c.currency : '';
      net.set(k, (net.get(k) ?? 0) + c.valueBase);
    }
    for (const [currency, value] of net) {
      if (value > 0) out.items.push({ symbol: null, value, currency });
      else if (value < 0) out.negativeCash++;
    }
  }
  return out;
}

function group(items: readonly Item[], dim: Dimension, classify: Classify): Slice[] {
  const total = items.reduce((a, i) => a + i.value, 0);
  const map = new Map<string, Slice>();
  for (const it of items) {
    const key = keyOf(dim, it, classify);
    let s = map.get(key);
    if (!s) {
      s = { key, label: label(key), value: 0, weight: 0, symbols: [] };
      map.set(key, s);
    }
    s.value += it.value;
    if (it.symbol !== null && !s.symbols.includes(it.symbol)) s.symbols.push(it.symbol);
  }
  const out = [...map.values()];
  for (const s of out) s.weight = total > 0 ? s.value / total : 0;
  return out.sort((a, b) => b.value - a.value || a.label.localeCompare(b.label));
}

/** Weights are shares of the shown (positive) slices, so they always sum to 1. */
export function allocate(
  rows: readonly ValuationRow[],
  cash: readonly CashRow[],
  classify: Classify,
  dim: Dimension,
  opts: { includeCash: boolean },
): Allocation {
  const { items, excluded, shorts, negativeCash } = collect(
    rows,
    cash,
    opts.includeCash,
    dim === 'currency',
  );
  return {
    slices: group(items, dim, classify),
    total: items.reduce((a, i) => a + i.value, 0),
    excluded,
    shorts,
    negativeCash,
  };
}

/**
 * Keeps the `max` largest slices and folds the rest into "Other". A tail of one slice stays as it
 * is, so "Other" never stands for a single slice.
 */
export function collapseTop(slices: readonly Slice[], max = 8): Slice[] {
  if (slices.length <= max + 1) return [...slices];
  const head = slices.slice(0, max);
  const rest = slices.slice(max);
  return [
    ...head,
    {
      key: OTHER,
      label: 'Other',
      value: rest.reduce((a, s) => a + s.value, 0),
      weight: rest.reduce((a, s) => a + s.weight, 0),
      symbols: rest.flatMap((s) => s.symbols),
    },
  ];
}

export interface ConcentrationWarning {
  kind: 'holding' | 'sector';
  key: string;
  label: string;
  /** 0..1 of the shown portfolio value (cash included). */
  weight: number;
  /** The threshold crossed, in percent. */
  threshold: number;
}

/**
 * Holdings and sectors strictly above their thresholds, as a share of the shown positive value of
 * the whole portfolio including cash (independent of the view's cash toggle).
 */
export function concentrationWarnings(
  rows: readonly ValuationRow[],
  cash: readonly CashRow[],
  classify: Classify,
  limits: { holdingPct: number; sectorPct: number },
): ConcentrationWarning[] {
  const { items } = collect(rows, cash, true, false);
  const out: ConcentrationWarning[] = [];
  const over = (w: number, pct: number) => pct > 0 && w * 100 > pct + 1e-9;
  for (const s of group(items, 'holding', classify))
    if (s.key !== CASH && over(s.weight, limits.holdingPct))
      out.push({
        kind: 'holding',
        key: s.key,
        label: s.label,
        weight: s.weight,
        threshold: limits.holdingPct,
      });
  for (const s of group(items, 'sector', classify))
    if (s.key !== CASH && s.key !== UNCLASSIFIED && over(s.weight, limits.sectorPct))
      out.push({
        kind: 'sector',
        key: s.key,
        label: s.label,
        weight: s.weight,
        threshold: limits.sectorPct,
      });
  return out;
}
