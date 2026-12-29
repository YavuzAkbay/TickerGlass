/**
 * Movers: the screener scan behind a ranking the hotlist API cannot give (one sector only, or
 * gainers and losers over a week, month or year to date).
 */
import type { HotlistKind, HotlistRow } from '../hotlists/kinds';
import { HOTLIST_LIMIT } from '../hotlists/kinds';
import type { Group, Rule, ScanRequest, ScanRow, Universe } from '../screener/server/types';
import { PERIOD_FIELD, type Sector, type SectorPeriod } from './model';

interface Ranking {
  /** Field shown as the row's value, and the sort key. */
  field: string;
  dir: 'asc' | 'desc';
  rules: readonly Rule[];
}

const above = (field: string, value: number): Rule => ({ field, op: '>', value });
const below = (field: string, value: number): Rule => ({ field, op: '<', value });
const is = (field: string, value: boolean | string): Rule => ({ field, op: '=', value });

/** The same rankings as the server's hotlists (services/screener/hotlists.py). */
const RANKINGS: Record<HotlistKind, Ranking> = {
  gainers: { field: 'chg1d', dir: 'desc', rules: [above('chg1d', 0)] },
  losers: { field: 'chg1d', dir: 'asc', rules: [below('chg1d', 0)] },
  active: { field: 'avgDollarVol30', dir: 'desc', rules: [above('avgDollarVol30', 0)] },
  unusualVolume: {
    field: 'relVol',
    dir: 'desc',
    rules: [{ field: 'relVol', op: '>=', value: 2 }],
  },
  newHighs: { field: 'pctOffHi52', dir: 'desc', rules: [is('newHi52', true)] },
  newLows: { field: 'pctOffLo52', dir: 'asc', rules: [is('newLo52', true)] },
  oversold: { field: 'rsi14', dir: 'asc', rules: [below('rsi14', 30)] },
  overbought: { field: 'rsi14', dir: 'desc', rules: [above('rsi14', 70)] },
  gapUp: { field: 'gapPct', dir: 'desc', rules: [above('gapPct', 0)] },
  gapDown: { field: 'gapPct', dir: 'asc', rules: [below('gapPct', 0)] },
  goldenCross: {
    field: 'daysSinceCross',
    dir: 'asc',
    rules: [is('smaCross', 'golden'), { field: 'daysSinceCross', op: '<=', value: 5 }],
  },
};

const sectorRule = (sector: Sector): Rule => ({
  field: 'sector',
  op: 'in',
  value: [...sector.match],
});

export const sectorFilter = (sector: Sector): Group => ({
  op: 'and',
  rules: [sectorRule(sector)],
});

/** A hotlist `universe` string as a scan universe. */
export function scanUniverse(universe: string): Universe {
  return universe.startsWith('list:')
    ? { kind: 'list', id: universe.slice(5) }
    : { kind: 'class', cls: universe as 'stocks' | 'etfs' | 'crypto' | 'commodities' };
}

/** Sectors exist for stocks (and lists of them), not for the other asset classes. */
export const hasSectors = (universe: string): boolean =>
  universe === 'stocks' || universe.startsWith('list:');

/**
 * The scan for `kind`, or null when the hotlist API answers it. `period` is only given for the
 * gainers and losers view; a hotlist picked by name keeps its own last close metric.
 */
export function moversScan(
  kind: HotlistKind,
  universe: string,
  sector: Sector | null,
  period: SectorPeriod | null,
): ScanRequest | null {
  const periodField = period && period !== '1D' ? PERIOD_FIELD[period] : null;
  if (!sector && !periodField) return null;
  let r = RANKINGS[kind];
  if (periodField) {
    const rule = kind === 'losers' ? below : above;
    r = { field: periodField, dir: r.dir, rules: [rule(periodField, 0)] };
  }
  return {
    universe: scanUniverse(universe),
    filter: { op: 'and', rules: [...r.rules, ...(sector ? [sectorRule(sector)] : [])] },
    sort: { field: r.field, dir: r.dir },
    limit: HOTLIST_LIMIT,
    offset: 0,
    fields: [...new Set(['last', 'chg1d', r.field])],
  };
}

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/** Scan rows in the hotlist row shape; the value is the request's sort field. */
export function scanToRows(rows: readonly ScanRow[], field: string): HotlistRow[] {
  return rows.map((r) => ({
    symbol: r.symbol,
    name: r.name,
    value: num(r.values[field]),
    last: num(r.values.last),
    chg1d: num(r.values.chg1d),
  }));
}
