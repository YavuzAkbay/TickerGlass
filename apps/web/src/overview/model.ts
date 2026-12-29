/**
 * Market overview: pure logic (universe mapping, sector rows, breadth tile values). The screen is
 * docs/overview.md; nothing here touches the network or the DOM.
 */
import type { MessageKey } from '../i18n';
import { HOTLIST_LIMIT } from '../hotlists/kinds';
import { HEATMAP_LIVE_CAP, type ColorMetricId } from '../heatmap/metrics';
import { MAX_WS_SYMBOLS } from '../quotes/stream';
import type { LiveQuote } from '../quotes/types';
import type { Universe as ScanUniverse } from '../screener/server/types';

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

// ------------------------------------------------------------------ universes

export const OVERVIEW_UNIVERSE_IDS = ['sp500', 'ndx100', 'stocks'] as const;
export type OverviewUniverseId = (typeof OVERVIEW_UNIVERSE_IDS)[number];
export const DEFAULT_OVERVIEW_UNIVERSE: OverviewUniverseId = 'sp500';

export interface OverviewUniverse {
  id: OverviewUniverseId;
  label: MessageKey;
  /** `universe` of `GET /screener/hotlists`. */
  hotlist: string;
  /** `universe` code of `GET /breadth/universes`. */
  breadth: string;
  /** `universe` of a screener scan (the heatmap's members). */
  scan: ScanUniverse;
}

export const OVERVIEW_UNIVERSES: Record<OverviewUniverseId, OverviewUniverse> = {
  sp500: {
    id: 'sp500',
    label: 'ov.uni.sp500',
    hotlist: 'list:sp500',
    breadth: 'SP500',
    scan: { kind: 'list', id: 'sp500' },
  },
  ndx100: {
    id: 'ndx100',
    label: 'ov.uni.ndx100',
    hotlist: 'list:ndx100',
    breadth: 'NDX100',
    scan: { kind: 'list', id: 'ndx100' },
  },
  stocks: {
    id: 'stocks',
    label: 'ov.uni.stocks',
    hotlist: 'stocks',
    breadth: 'STOCKS',
    scan: { kind: 'class', cls: 'stocks' },
  },
};

export const isOverviewUniverse = (v: unknown): v is OverviewUniverseId =>
  typeof v === 'string' && (OVERVIEW_UNIVERSE_IDS as readonly string[]).includes(v);

/** Heatmap tiles asked for: the biggest by market cap (the scan cap). */
export const HEATMAP_TOP = 500;

// ------------------------------------------------------------------ indices

export interface IndexDef {
  symbol: string;
  name: MessageKey;
}

export const INDEXES: readonly IndexDef[] = [
  { symbol: '^GSPC', name: 'ov.idx.gspc' },
  { symbol: '^IXIC', name: 'ov.idx.ixic' },
  { symbol: '^DJI', name: 'ov.idx.dji' },
  { symbol: '^RUT', name: 'ov.idx.rut' },
  { symbol: '^VIX', name: 'ov.idx.vix' },
];

// ------------------------------------------------------------------ sectors

export const SECTOR_PERIODS = ['1D', '1W', '1M', 'YTD'] as const;
export type SectorPeriod = (typeof SECTOR_PERIODS)[number];
export const DEFAULT_SECTOR_PERIOD: SectorPeriod = '1D';

export const isSectorPeriod = (v: unknown): v is SectorPeriod =>
  typeof v === 'string' && (SECTOR_PERIODS as readonly string[]).includes(v);

/** Snapshot field and heatmap colour metric of each period. */
export const PERIOD_FIELD: Record<SectorPeriod, string> = {
  '1D': 'chg1d',
  '1W': 'perf1w',
  '1M': 'perf1m',
  YTD: 'perfYtd',
};
export const PERIOD_COLOR: Record<SectorPeriod, ColorMetricId> = {
  '1D': 'change1d',
  '1W': 'perf1w',
  '1M': 'perf1m',
  YTD: 'perfYtd',
};

export interface Sector {
  symbol: string;
  name: MessageKey;
  /** Values of the screener's `sector` field (the data provider's names and GICS). */
  match: readonly string[];
}

/** The 11 SPDR sector ETFs. */
export const SECTORS: readonly Sector[] = [
  { symbol: 'XLK', name: 'ov.sec.XLK', match: ['Technology', 'Information Technology'] },
  { symbol: 'XLF', name: 'ov.sec.XLF', match: ['Financial Services', 'Financials'] },
  { symbol: 'XLE', name: 'ov.sec.XLE', match: ['Energy'] },
  { symbol: 'XLV', name: 'ov.sec.XLV', match: ['Healthcare', 'Health Care'] },
  { symbol: 'XLI', name: 'ov.sec.XLI', match: ['Industrials'] },
  { symbol: 'XLY', name: 'ov.sec.XLY', match: ['Consumer Cyclical', 'Consumer Discretionary'] },
  { symbol: 'XLP', name: 'ov.sec.XLP', match: ['Consumer Defensive', 'Consumer Staples'] },
  { symbol: 'XLU', name: 'ov.sec.XLU', match: ['Utilities'] },
  { symbol: 'XLB', name: 'ov.sec.XLB', match: ['Basic Materials', 'Materials'] },
  { symbol: 'XLRE', name: 'ov.sec.XLRE', match: ['Real Estate'] },
  { symbol: 'XLC', name: 'ov.sec.XLC', match: ['Communication Services'] },
];
export const SECTOR_SYMBOLS: readonly string[] = SECTORS.map((s) => s.symbol);

export interface SectorRow {
  symbol: string;
  name: MessageKey;
  /** Percent over the period; null when unknown. */
  value: number | null;
}

type SnapLike = Readonly<Record<string, number | string | boolean | null | undefined>>;

/** Value of one sector for `period`: the live day change for 1D (snapshot as fallback). */
export function sectorValue(
  period: SectorPeriod,
  snap: SnapLike | undefined,
  quote: Pick<LiveQuote, 'changePercent'> | undefined,
): number | null {
  const fromSnap = num(snap?.[PERIOD_FIELD[period]]);
  return period === '1D' ? (num(quote?.changePercent) ?? fromSnap) : fromSnap;
}

/** The eleven sectors with their value, best first; unknown values last (ties keep ETF order). */
export function sectorRows(
  period: SectorPeriod,
  snaps: Readonly<Record<string, SnapLike | undefined>>,
  quotes: Readonly<Record<string, Pick<LiveQuote, 'changePercent'> | undefined>>,
): SectorRow[] {
  return SECTORS.map((s, i) => ({
    symbol: s.symbol,
    name: s.name,
    value: sectorValue(period, snaps[s.symbol], quotes[s.symbol]),
    i,
  }))
    .sort((a, b) => {
      if (a.value === null || b.value === null)
        return a.value === b.value ? a.i - b.i : a.value === null ? 1 : -1;
      return b.value - a.value || a.i - b.i;
    })
    .map(({ symbol, name, value }) => ({ symbol, name, value }));
}

/** Largest absolute value of the rows (the bars' scale); 0 when none is known. */
export function maxAbs(rows: readonly { value: number | null }[]): number {
  let m = 0;
  for (const r of rows) if (r.value !== null) m = Math.max(m, Math.abs(r.value));
  return m;
}

// ------------------------------------------------------------------ breadth

export interface BreadthUniverse {
  universe: string;
  name: string;
  from: string;
  to: string;
  days: number;
  members: number;
  latest: Record<string, number | null>;
  symbols: Record<string, string>;
}

export interface BreadthPayload {
  universes: BreadthUniverse[];
  metrics: { metric: string; name: string }[];
}

/** The stored breadth of a universe code (`SP500`), if the server has any. */
export function findBreadth(
  payload: BreadthPayload | null | undefined,
  code: string,
): BreadthUniverse | null {
  return payload?.universes?.find((u) => u.universe === code) ?? null;
}

/** Daily bars of a series, as the API sends them (`t` unix seconds). */
export interface SeriesBars {
  t: number[];
  c: number[];
}

/** Closes that are finite numbers (a series never carries gaps, but a bad row is skipped). */
export function seriesCloses(bars: SeriesBars | null | undefined): number[] {
  return (bars?.c ?? []).filter((v) => Number.isFinite(v));
}

/** Last value minus the one before; null with fewer than two points. */
export function lastChange(closes: readonly number[]): number | null {
  if (closes.length < 2) return null;
  return closes[closes.length - 1]! - closes[closes.length - 2]!;
}

/** Session day (UTC `YYYY-MM-DD`) of the newest bar; null without bars. */
export function lastDay(bars: SeriesBars | null | undefined): string | null {
  const t = bars?.t?.[bars.t.length - 1];
  return typeof t === 'number' && Number.isFinite(t)
    ? new Date(t * 1000).toISOString().slice(0, 10)
    : null;
}

/** A percent meter's fill (0..100), clamped; null when the value is unknown. */
export function meterFill(v: number | null | undefined): number | null {
  const n = num(v);
  return n === null ? null : Math.max(0, Math.min(100, n));
}

/** `a` as a percent of `a + b` (the share of a split bar); null when neither is known or both 0. */
export function splitShare(
  a: number | null | undefined,
  b: number | null | undefined,
): number | null {
  const x = num(a);
  const y = num(b);
  if (x === null || y === null || x < 0 || y < 0 || x + y === 0) return null;
  return (x / (x + y)) * 100;
}

/** Direction class of a signed number (`up` / `down` / none). */
export function signClass(v: number | null | undefined): string {
  const n = num(v);
  return n === null || n === 0 ? '' : n > 0 ? 'up' : 'down';
}

/** Series to load for the breadth tiles of `u`: the meters' day changes and the McClellan sparkline. */
export const BREADTH_SERIES_METRICS = ['ABOVE20', 'ABOVE50', 'ABOVE200', 'MCO'] as const;

export function breadthSeriesSymbols(u: BreadthUniverse | null): Record<string, string> {
  const out: Record<string, string> = {};
  if (!u) return out;
  for (const m of BREADTH_SERIES_METRICS) {
    const s = u.symbols?.[m];
    if (typeof s === 'string') out[m] = s;
  }
  return out;
}

// ------------------------------------------------------------------ movers

/** Rows of each side in the "gainers and losers" view. */
export const LEADER_ROWS = 5;

// ------------------------------------------------------------------ live budget

/** Quote symbols the other parts keep on the socket: indexes, sectors and the movers rows. */
export const OVERVIEW_LIVE_RESERVED = INDEXES.length + SECTORS.length + HOTLIST_LIMIT;

/** Heatmap tiles that may get live quotes so the rest of the screen stays within the socket cap. */
export function heatLiveCap(
  reserved: number = OVERVIEW_LIVE_RESERVED,
  max: number = MAX_WS_SYMBOLS,
  cap: number = HEATMAP_LIVE_CAP,
): number {
  return Math.max(0, Math.min(cap, max - reserved));
}

/** `day` when it is older than the universe's latest day (a tile only states a date then). */
export function staleDay(day: string | null, latest: string): string | null {
  return day !== null && day < latest ? day : null;
}
