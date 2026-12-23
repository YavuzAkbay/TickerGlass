import { describe, expect, it } from 'vitest';
import {
  MAX_REVIEW_CHARS,
  median,
  reviewBrief,
  reviewRows,
  uniqueSymbols,
  type ReviewRow,
} from './reviewBrief';

const rowFor = (symbol: string, over: Partial<ReviewRow> = {}): ReviewRow => ({
  ...reviewRows([symbol], {}, {})[0]!,
  ...over,
});

describe('reviewRows', () => {
  it('merges quote and snapshot fields in list order', () => {
    const rows = reviewRows(
      ['AAPL', 'BTC-USD'],
      { AAPL: { last: 190.5, changePercent: 1.2 }, 'BTC-USD': { last: 60000, changePercent: -2 } },
      { AAPL: { perf1m: 5, rsi14: 61, sector: 'Technology', daysToEarnings: 3, relVol: 1.4 } },
      { AAPL: { section: 'Core', flag: 'red' } },
    );
    expect(rows.map((r) => r.symbol)).toEqual(['AAPL', 'BTC-USD']);
    expect(rows[0]).toMatchObject({
      last: 190.5,
      chg: 1.2,
      perf1m: 5,
      rsi14: 61,
      sector: 'Technology',
      daysToEarnings: 3,
      section: 'Core',
      flag: 'red',
    });
    expect(rows[1]).toMatchObject({ last: 60000, perf1m: null, sector: null });
  });

  it('ignores non-finite and wrongly typed values', () => {
    const [r] = reviewRows(
      ['X'],
      { X: { last: NaN, changePercent: null } },
      { X: { rsi14: 'x', sector: ' ' } },
    );
    expect(r).toMatchObject({ last: null, chg: null, rsi14: null, sector: null });
  });
});

describe('median', () => {
  it('handles odd, even and empty', () => {
    expect(median([3, 1, 2])).toBe(2);
    expect(median([1, 2, null, 3, 4])).toBe(2.5);
    expect(median([null])).toBeNull();
  });
});

describe('reviewBrief', () => {
  const opts = { title: 'Tech', asOf: '2026-12-18 10:00' };

  it('writes the aggregates', () => {
    const rows = [
      rowFor('A', {
        chg: 1,
        perf1m: 10,
        pctVsSma200: 5,
        pctVsSma50: 2,
        sector: 'Tech',
        daysToEarnings: 2,
      }),
      rowFor('B', {
        chg: -1,
        perf1m: -4,
        pctVsSma200: -3,
        pctVsSma50: 1,
        sector: 'Tech',
        daysToEarnings: 30,
      }),
      rowFor('C', { chg: 0, perf1m: 2, pctVsSma200: 8, pctVsSma50: -1, sector: 'Energy' }),
    ];
    const text = reviewBrief(rows, opts);
    expect(text).toContain('Watchlist: Tech');
    expect(text).toContain('Symbols: 3');
    expect(text).toContain('Above 200-day average: 2 of 3 (67%)');
    expect(text).toContain('Above 50-day average: 2 of 3 (67%)');
    expect(text).toContain('Median 1-month performance: 2.0%');
    expect(text).toContain('Today: 1 up, 1 down');
    expect(text).toContain('Sectors (top 6): Tech 2, Energy 1');
    expect(text).toContain('Earnings within 7 days: A (2d)');
  });

  it('says n/a when nothing is known', () => {
    const text = reviewBrief([rowFor('X')], opts);
    expect(text).toContain('Above 200-day average: n/a');
    expect(text).toContain('Median 1-month performance: n/a');
    expect(text).toContain('Earnings within 7 days: none');
    expect(text).toContain('Rows without screener data (quote fields only): 1');
  });

  it('caps the table at 60 rows and lists the rest by 1-month performance', () => {
    const rows = Array.from({ length: 65 }, (_, i) => rowFor(`S${i}`, { perf1m: i }));
    const text = reviewBrief(rows, opts);
    expect(text).toContain('S59 |');
    expect(text).not.toContain('S60 |');
    expect(text).toContain('5 more not in table (symbol, 1m%): S60 60.0, S61 61.0');
  });

  it('keeps the table in list order and tags sections', () => {
    const text = reviewBrief([rowFor('ZZ', { section: 'Core' }), rowFor('AA')], opts);
    expect(text.indexOf('ZZ [Core]')).toBeLessThan(text.indexOf('AA |'));
  });

  it('counts rows without a quote', () => {
    const text = reviewBrief([rowFor('X'), rowFor('Y', { last: 5 })], opts);
    expect(text).toContain('Rows without quote: 1');
  });

  it('stays within the cap with 500 symbols and very long names, and still says how many are left', () => {
    const long = 'S'.repeat(300);
    const rows = Array.from({ length: 500 }, (_, i) =>
      rowFor(`LONGSYMBOL${i}`, { perf1m: 1.5, sector: long }),
    );
    const text = reviewBrief(rows, { title: long, asOf: 'now' });
    expect(text.length).toBeLessThanOrEqual(MAX_REVIEW_CHARS);
    expect(text).not.toContain(long);
    expect(text).toMatch(/… \+\d+ more$/);
    expect(text).toMatch(/\d+ more not in table/);
  });
});

describe('uniqueSymbols', () => {
  it('upper-cases and removes duplicates keeping order', () => {
    expect(uniqueSymbols(['aapl', 'MSFT', 'AAPL', ' msft ', ''])).toEqual(['AAPL', 'MSFT']);
  });
});
