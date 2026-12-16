import { describe, expect, it } from 'vitest';
import { parseOverviewPrefs } from './prefs';

const ROT = {
  rrgSource: 'sectors',
  rrgBenchmark: 'SPY',
  rrgFrame: 'weekly',
  rrgTail: 8,
  rrgHidden: {},
};

describe('parseOverviewPrefs', () => {
  it('keeps valid fields independently and defaults the rest', () => {
    expect(parseOverviewPrefs({ universe: 'stocks' })).toEqual({
      universe: 'stocks',
      period: '1D',
      ...ROT,
    });
    expect(parseOverviewPrefs({ period: 'YTD', universe: 42 })).toEqual({
      universe: 'sp500',
      period: 'YTD',
      ...ROT,
    });
    expect(parseOverviewPrefs('x')).toEqual({ universe: 'sp500', period: '1D', ...ROT });
    expect(parseOverviewPrefs([])).toEqual({ universe: 'sp500', period: '1D', ...ROT });
  });

  it('migrates v1 (universe + period only): both kept, rotation defaults', () => {
    expect(parseOverviewPrefs({ universe: 'ndx100', period: '1M' })).toEqual({
      universe: 'ndx100',
      period: '1M',
      ...ROT,
    });
  });

  it('reads and validates the rotation fields', () => {
    expect(
      parseOverviewPrefs({
        rrgSource: 'list:abc',
        rrgBenchmark: 'qqq',
        rrgFrame: 'daily',
        rrgTail: 12,
        rrgHidden: { 'list:abc': ['AAPL'] },
      }),
    ).toMatchObject({
      rrgSource: 'list:abc',
      rrgBenchmark: 'QQQ',
      rrgFrame: 'daily',
      rrgTail: 12,
      rrgHidden: { 'list:abc': ['AAPL'] },
    });
    expect(
      parseOverviewPrefs({ rrgSource: 'x', rrgBenchmark: 'A B', rrgFrame: 'hourly', rrgTail: 99 }),
    ).toMatchObject(ROT);
  });

  it('falls back per field on bad rotation values', () => {
    const bad = parseOverviewPrefs({
      rrgSource: 5,
      rrgBenchmark: 'BREADTH:SP500.MCO',
      rrgFrame: 'monthly',
      rrgTail: 0,
      rrgHidden: { sectors: 'XLK', 'list:a': ['A'] },
    });
    expect(bad).toMatchObject({ ...ROT, rrgHidden: { 'list:a': ['A'] } });
    expect(parseOverviewPrefs({ rrgTail: 1.5 }).rrgTail).toBe(8);
    expect(parseOverviewPrefs({ rrgTail: 20 }).rrgTail).toBe(20);
    expect(parseOverviewPrefs({ rrgBenchmark: '' }).rrgBenchmark).toBe('SPY');
  });
});
