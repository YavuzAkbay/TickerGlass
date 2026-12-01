import { describe, expect, it } from 'vitest';
import type { OptionContract } from './api';
import {
  buildRows,
  daysUntil,
  expectedMoveLabel,
  expiryOption,
  fmtCount,
  fmtExpiry,
  fmtIv,
  fmtMove,
  fmtPct,
  fmtRange,
  fmtStrike,
  nearestStrikeIndex,
  rowsOfSide,
  smileSeries,
  smileStats,
  spotDividerIndex,
} from './chain';

const c = (strike: number | null, o: Partial<OptionContract> = {}): OptionContract => ({
  contract: `X${strike}`,
  strike,
  last: null,
  bid: null,
  ask: null,
  change: null,
  volume: null,
  openInterest: null,
  iv: null,
  itm: false,
  ...o,
});

describe('buildRows', () => {
  it('joins calls and puts by strike, lowest first, and drops strike-less contracts', () => {
    const rows = buildRows([c(110), c(100), c(null)], [c(100), c(90)]);
    expect(rows.map((r) => r.strike)).toEqual([90, 100, 110]);
    expect(rows[0]).toMatchObject({ call: null });
    expect(rows[1]!.call).not.toBeNull();
    expect(rows[1]!.put).not.toBeNull();
    expect(rows[2]).toMatchObject({ put: null });
  });

  it('keeps one side with rowsOfSide', () => {
    const rows = buildRows([c(100)], [c(90), c(100)]);
    expect(rowsOfSide(rows, 'calls').map((r) => r.strike)).toEqual([100]);
    expect(rowsOfSide(rows, 'puts').map((r) => r.strike)).toEqual([90, 100]);
    expect(rowsOfSide(rows, 'both')).toHaveLength(2);
  });
});

describe('nearest strike and spot divider', () => {
  it('finds the strike closest to the spot (lower on a tie)', () => {
    expect(nearestStrikeIndex([90, 100, 110], 103)).toBe(1);
    expect(nearestStrikeIndex([90, 100, 110], 106)).toBe(2);
    expect(nearestStrikeIndex([90, 100], 95)).toBe(0);
  });
  it('is -1 without strikes or a spot', () => {
    expect(nearestStrikeIndex([], 100)).toBe(-1);
    expect(nearestStrikeIndex([90], null)).toBe(-1);
    expect(nearestStrikeIndex([90], Number.NaN)).toBe(-1);
  });
  it('puts the divider before the first strike above the spot', () => {
    const rows = buildRows([c(90), c(100), c(110)], []);
    expect(spotDividerIndex(rows, 95)).toBe(1);
    expect(spotDividerIndex(rows, 100)).toBe(2);
    expect(spotDividerIndex(rows, 80)).toBe(0);
    expect(spotDividerIndex(rows, 120)).toBe(3);
    expect(spotDividerIndex(rows, null)).toBe(-1);
    expect(spotDividerIndex([], 100)).toBe(-1);
  });
});

describe('smile', () => {
  it('turns IV into percent, sorts by strike and ignores dead quotes and gaps', () => {
    const pts = smileSeries([
      c(110, { iv: 0.3 }),
      c(100, { iv: 0.25 }),
      c(105, { iv: 0.005 }),
      c(95, { iv: null }),
      c(null, { iv: 0.4 }),
      c(90, { iv: 0.01 }),
    ]);
    expect(pts.map((p) => p.strike)).toEqual([90, 100, 110]);
    expect(pts[1]!.iv).toBeCloseTo(25);
  });

  it('finds the low, high and at-the-money points over both sides', () => {
    const calls = smileSeries([c(90, { iv: 0.4 }), c(100, { iv: 0.25 })]);
    const puts = smileSeries([c(100, { iv: 0.27 }), c(110, { iv: 0.2 })]);
    const s = smileStats([calls, puts], 101)!;
    expect(s.min).toEqual({ strike: 110, iv: 20 });
    expect(s.max.strike).toBe(90);
    expect(s.atm?.strike).toBe(100);
    expect(smileStats([[], []], 100)).toBeNull();
    expect(smileStats([calls], null)!.atm).toBeNull();
  });
});

describe('formatting', () => {
  it('shows a missing number as an em dash', () => {
    expect(fmtIv(null)).toBe('—');
    expect(fmtPct(undefined)).toBe('—');
    expect(fmtCount(null)).toBe('—');
    expect(fmtMove(null)).toBe('—');
    expect(fmtRange({ lower: 1, upper: null })).toBe('—');
  });
  it('formats IV, percent, counts, strikes and ranges', () => {
    expect(fmtIv(0.2534)).toBe('25.3%');
    expect(fmtPct(4.23)).toBe('4.2%');
    expect(fmtCount(12345)).toBe('12,345');
    expect(fmtStrike(152.5)).toBe('152.5');
    expect(fmtStrike(150)).toBe('150');
    expect(fmtMove(-6.123)).toBe('±6.12');
    expect(fmtRange({ lower: 94.1, upper: 105.9 })).toBe('94.10 – 105.90');
  });
});

describe('expiries', () => {
  const NOW = Date.UTC(2026, 11, 1, 15);
  it('counts whole UTC days to an expiry', () => {
    expect(daysUntil('2026-12-19', NOW)).toBe(18);
    expect(daysUntil('2026-12-01', NOW)).toBe(0);
    expect(daysUntil('nope', NOW)).toBeNull();
  });
  it('labels the date, with the year and days to expiry in the select', () => {
    expect(fmtExpiry('2026-12-19')).toBe('Dec 19');
    expect(fmtExpiry('2026-12-19', true)).toBe('Dec 19, 2026');
    expect(fmtExpiry('bad')).toBe('bad');
    expect(expiryOption('2026-12-19', NOW)).toBe('Dec 19, 2026 · 18d');
  });
  it('labels the chart band', () => {
    expect(expectedMoveLabel(4.23, '2026-12-19')).toBe('±4.2% to Dec 19');
    expect(expectedMoveLabel(-4.23, '2026-12-19')).toBe('±4.2% to Dec 19');
  });
});
