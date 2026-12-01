import { describe, expect, it } from 'vitest';
import type { OptionsResponse } from './api';
import { buildMoveLines, MOVE_COLOR } from './attach';

const data = (summary: Partial<OptionsResponse['summary']>, expiry: string | null = '2026-12-19') =>
  ({
    symbol: 'AAA',
    currency: 'USD',
    spot: 100,
    expiries: ['2026-12-19'],
    expiry,
    calls: [],
    puts: [],
    summary: {
      daysToExpiry: 18,
      atmStrike: 100,
      atmIv: 0.25,
      expectedMove: 4.2,
      expectedMovePct: 4.2,
      upper: 104.2,
      lower: 95.8,
      straddle: 5,
      putCallVolume: null,
      putCallOi: null,
      ...summary,
    },
  }) as OptionsResponse;

describe('buildMoveLines', () => {
  it('draws the upper and lower bound as labelled dashed lines on the main pane', () => {
    const lines = buildMoveLines(data({}));
    expect(lines.map((l) => [l.id, l.price])).toEqual([
      ['move-upper', 104.2],
      ['move-lower', 95.8],
    ]);
    expect(lines[0]).toMatchObject({
      paneId: 'main',
      lineStyle: 'dashed',
      color: MOVE_COLOR,
      label: '±4.2% to Dec 19',
      axisLabel: false,
    });
  });
  it('draws nothing without a bound, an expiry or data', () => {
    expect(buildMoveLines(data({ upper: null }))).toEqual([]);
    expect(buildMoveLines(data({ lower: null }))).toEqual([]);
    expect(buildMoveLines(data({}, null))).toEqual([]);
    expect(buildMoveLines(null)).toEqual([]);
  });
  it('leaves the label off when the percent is unknown', () => {
    expect(buildMoveLines(data({ expectedMovePct: null }))[0]).not.toHaveProperty('label');
  });
});
