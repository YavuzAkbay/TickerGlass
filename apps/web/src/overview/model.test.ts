import { describe, expect, it } from 'vitest';
import { MAX_WS_SYMBOLS } from '../quotes/stream';
import {
  OVERVIEW_LIVE_RESERVED,
  OVERVIEW_UNIVERSES,
  heatLiveCap,
  staleDay,
  SECTORS,
  barSpan,
  breadthSeriesSymbols,
  findBreadth,
  lastChange,
  lastDay,
  maxAbs,
  meterFill,
  sectorRows,
  sectorValue,
  seriesCloses,
  signClass,
  splitShare,
  type BreadthPayload,
} from './model';
import { parseOverviewPrefs } from './prefs';

describe('universes', () => {
  it('maps each choice to the hotlist, breadth and scan universes', () => {
    expect(OVERVIEW_UNIVERSES.sp500).toMatchObject({ hotlist: 'list:sp500', breadth: 'SP500' });
    expect(OVERVIEW_UNIVERSES.ndx100).toMatchObject({ hotlist: 'list:ndx100', breadth: 'NDX100' });
    expect(OVERVIEW_UNIVERSES.stocks).toMatchObject({
      hotlist: 'stocks',
      breadth: 'STOCKS',
      scan: { kind: 'class', cls: 'stocks' },
    });
  });

  it('validates persisted prefs', () => {
    expect(parseOverviewPrefs({ universe: 'ndx100', period: 'YTD' })).toMatchObject({
      universe: 'ndx100',
      period: 'YTD',
    });
    expect(parseOverviewPrefs({ universe: 'dax', period: '5Y' })).toMatchObject({
      universe: 'sp500',
      period: '1D',
    });
    expect(parseOverviewPrefs(null)).toMatchObject({ universe: 'sp500', period: '1D' });
  });
});

describe('sectors', () => {
  const snaps = {
    XLK: { chg1d: 1, perf1w: 3, perf1m: -1, perfYtd: 20 },
    XLF: { chg1d: -2, perf1w: 1, perf1m: 4, perfYtd: 5 },
    XLE: { chg1d: 0.5 },
  };

  it('has the eleven SPDR sectors', () => {
    expect(SECTORS.map((s) => s.symbol)).toEqual([
      'XLK',
      'XLF',
      'XLE',
      'XLV',
      'XLI',
      'XLY',
      'XLP',
      'XLU',
      'XLB',
      'XLRE',
      'XLC',
    ]);
  });

  it('reads the period field, the live change for 1D only', () => {
    expect(sectorValue('1W', snaps.XLK, { changePercent: 9 })).toBe(3);
    expect(sectorValue('1D', snaps.XLK, { changePercent: 9 })).toBe(9);
    expect(sectorValue('1D', snaps.XLK, undefined)).toBe(1);
    expect(sectorValue('YTD', snaps.XLE, undefined)).toBeNull();
    expect(sectorValue('1M', undefined, undefined)).toBeNull();
  });

  it('sorts best first with unknown values last', () => {
    const rows = sectorRows('1M', snaps, {});
    expect(rows.slice(0, 2).map((r) => r.symbol)).toEqual(['XLF', 'XLK']);
    expect(rows).toHaveLength(11);
    expect(rows.slice(2).every((r) => r.value === null)).toBe(true);
    // Unknown ones keep the ETF order.
    expect(rows.slice(2, 4).map((r) => r.symbol)).toEqual(['XLE', 'XLV']);
  });

  it('scales diverging bars', () => {
    expect(maxAbs([{ value: -3 }, { value: 2 }, { value: null }])).toBe(3);
    expect(maxAbs([{ value: null }])).toBe(0);
    expect(barSpan(-3, 3)).toEqual({ side: 'down', pct: 50 });
    expect(barSpan(1.5, 3)).toEqual({ side: 'up', pct: 25 });
    expect(barSpan(null, 3).pct).toBe(0);
    expect(barSpan(1, 0).pct).toBe(0);
  });
});

describe('breadth', () => {
  const payload: BreadthPayload = {
    metrics: [],
    universes: [
      {
        universe: 'SP500',
        name: 'S&P 500',
        from: '2026-01-05',
        to: '2026-12-15',
        days: 200,
        members: 500,
        latest: { ABOVE50: 61.2, MCO: -4.1 },
        symbols: { ABOVE20: 'BREADTH:SP500.ABOVE20', MCO: 'BREADTH:SP500.MCO', HIGHS: 'x' },
      },
    ],
  };

  it('finds a universe by code', () => {
    expect(findBreadth(payload, 'SP500')?.members).toBe(500);
    expect(findBreadth(payload, 'NDX100')).toBeNull();
    expect(findBreadth(null, 'SP500')).toBeNull();
  });

  it('lists the series to load', () => {
    expect(breadthSeriesSymbols(findBreadth(payload, 'SP500'))).toEqual({
      ABOVE20: 'BREADTH:SP500.ABOVE20',
      MCO: 'BREADTH:SP500.MCO',
    });
    expect(breadthSeriesSymbols(null)).toEqual({});
  });

  it('derives the day change, the as-of day and the meter fill', () => {
    const bars = { t: [1_790_000_000, 1_790_086_400], c: [50, 52.5] };
    expect(lastChange(seriesCloses(bars))).toBe(2.5);
    expect(lastChange([1])).toBeNull();
    expect(lastDay(bars)).toBe('2026-09-22');
    expect(lastDay({ t: [], c: [] })).toBeNull();
    expect(meterFill(120)).toBe(100);
    expect(meterFill(-3)).toBe(0);
    expect(meterFill(null)).toBeNull();
  });

  it('shares a split bar', () => {
    expect(splitShare(300, 100)).toBe(75);
    expect(splitShare(0, 0)).toBeNull();
    expect(splitShare(null, 5)).toBeNull();
    expect(signClass(-1)).toBe('down');
    expect(signClass(2)).toBe('up');
    expect(signClass(0)).toBe('');
    expect(signClass(null)).toBe('');
  });
});

describe('live budget', () => {
  it('keeps indexes, sectors and mover rows on the socket', () => {
    expect(OVERVIEW_LIVE_RESERVED).toBe(5 + 11 + 40);
    expect(heatLiveCap()).toBe(MAX_WS_SYMBOLS - OVERVIEW_LIVE_RESERVED);
    expect(heatLiveCap(56, 200, 200)).toBe(144);
    expect(heatLiveCap(0, 200, 120)).toBe(120);
    expect(heatLiveCap(250, 200, 200)).toBe(0);
  });

  it('states a tile date only when it is older than the universe day', () => {
    expect(staleDay('2026-11-05', '2026-11-05')).toBeNull();
    expect(staleDay('2026-11-04', '2026-11-05')).toBe('2026-11-04');
    expect(staleDay(null, '2026-11-05')).toBeNull();
  });
});
