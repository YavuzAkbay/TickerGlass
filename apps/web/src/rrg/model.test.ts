import { describe, expect, it } from 'vitest';
import {
  MAX_MEMBERS,
  isRrgSource,
  listMembers,
  normalizeBenchmark,
  parseHidden,
  parseTail,
  pruneRrg,
  seriesColor,
  seriesDash,
} from './model';

describe('normalizeBenchmark', () => {
  it('upper-cases plain symbols and rejects the rest', () => {
    expect(normalizeBenchmark(' spy ')).toBe('SPY');
    expect(normalizeBenchmark('^gspc')).toBe('^GSPC');
    expect(normalizeBenchmark('BREADTH:SP500.MCO')).toBeNull();
    expect(normalizeBenchmark('SPY/QQQ')).toBeNull();
    expect(normalizeBenchmark('')).toBeNull();
    expect(normalizeBenchmark(5)).toBeNull();
  });
});

describe('listMembers', () => {
  const sym = (symbol: string) => ({ type: 'symbol' as const, symbol });
  it('skips sections, expressions, BREADTH and LOCAL, and dedupes', () => {
    const r = listMembers({
      items: [
        sym('aapl'),
        { type: 'section', id: 's', title: 'x' },
        sym('AAPL'),
        sym('BREADTH:SP500.MCO'),
        sym('LOCAL:MINE'),
        sym('AAPL/MSFT'),
        sym('MSFT'),
      ],
    });
    expect(r).toEqual({ symbols: ['AAPL', 'MSFT'], capped: false });
  });
  it('caps at 20 and says so', () => {
    const items = Array.from({ length: 25 }, (_, i) => sym(`T${i}`));
    const r = listMembers({ items });
    expect(r.symbols).toHaveLength(MAX_MEMBERS);
    expect(r.capped).toBe(true);
  });
});

describe('parsers', () => {
  it('parseTail keeps whole numbers 1-20', () => {
    expect([1, 20, 8].map(parseTail)).toEqual([1, 20, 8]);
    expect([0, 21, 2.5, '5', null].map(parseTail)).toEqual([8, 8, 8, 8, 8]);
  });
  it('isRrgSource', () => {
    expect(isRrgSource('sectors')).toBe(true);
    expect(isRrgSource('list:abc')).toBe(true);
    expect(isRrgSource('list:')).toBe(false);
    expect(isRrgSource('other')).toBe(false);
  });
  it('parseHidden drops bad keys and values', () => {
    expect(parseHidden({ sectors: ['XLK', 'XLK', 3], bad: ['A'], 'list:a': [] })).toEqual({
      sectors: ['XLK'],
    });
    expect(parseHidden([])).toEqual({});
  });
  it('seriesColor is stable, distinct for the first 24 and wraps', () => {
    expect(new Set(Array.from({ length: 24 }, (_, i) => seriesColor(i))).size).toBe(24);
    expect(seriesColor(24)).toBe(seriesColor(0));
  });
});

describe('pruneRrg / seriesDash', () => {
  const prefs = {
    rrgSource: 'list:gone',
    rrgHidden: { 'list:gone': ['A'], 'list:ok': ['B'], sectors: ['XLK'] },
  };
  it('resets a gone source to the sectors and drops hidden entries of gone lists', () => {
    expect(pruneRrg(prefs, ['ok'])).toEqual({
      rrgSource: 'sectors',
      rrgHidden: { 'list:ok': ['B'], sectors: ['XLK'] },
    });
  });
  it('keeps the same object when nothing is gone', () => {
    const p = { rrgSource: 'list:ok', rrgHidden: { 'list:ok': ['B'] } };
    expect(pruneRrg(p, ['ok', 'x'])).toBe(p);
  });
  it('dashes only the third colour ring on', () => {
    expect([0, 8, 15, 16, 23].map(seriesDash)).toEqual([
      undefined,
      undefined,
      undefined,
      '4 3',
      '4 3',
    ]);
  });
});
