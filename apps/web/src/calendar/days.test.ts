import { describe, expect, it } from 'vitest';
import type { CalendarItem } from './api';
import { groupByDay } from './days';

const D = 86_400;
const NOW = Date.UTC(2026, 11, 1, 15, 30) / 1000; // Tue 2026-12-01 15:30 UTC
const MIDNIGHT = Date.UTC(2026, 11, 1) / 1000;

const item = (
  symbol: string,
  t: number,
  kind: CalendarItem['kind'] = 'earnings',
): CalendarItem => ({
  symbol,
  name: symbol,
  kind,
  t,
  mcap: null,
});

describe('groupByDay', () => {
  it('returns no groups for no items', () => {
    expect(groupByDay([], NOW)).toEqual([]);
  });

  it('groups by UTC date with offsets from today', () => {
    const g = groupByDay(
      [
        item('A', MIDNIGHT),
        item('B', MIDNIGHT + 3600),
        item('C', MIDNIGHT + D),
        item('D', MIDNIGHT + 3 * D, 'dividend'),
      ],
      NOW,
    );
    expect(g.map((x) => [x.day, x.offset, x.items.map((i) => i.symbol)])).toEqual([
      ['2026-12-01', 0, ['A', 'B']],
      ['2026-12-02', 1, ['C']],
      ['2026-12-04', 3, ['D']],
    ]);
    expect(g[0]!.t).toBe(MIDNIGHT);
  });

  it('sorts unsorted input and keeps the order within a day', () => {
    const g = groupByDay([item('Z', MIDNIGHT + D), item('Y', MIDNIGHT), item('X', MIDNIGHT)], NOW);
    expect(g.map((x) => x.day)).toEqual(['2026-12-01', '2026-12-02']);
    expect(g[0]!.items.map((i) => i.symbol)).toEqual(['Y', 'X']);
  });

  it('gives past days a negative offset', () => {
    expect(groupByDay([item('P', MIDNIGHT - D)], NOW)[0]!.offset).toBe(-1);
  });

  it('does not mutate the input', () => {
    const items = [item('B', MIDNIGHT + D), item('A', MIDNIGHT)];
    groupByDay(items, NOW);
    expect(items.map((i) => i.symbol)).toEqual(['B', 'A']);
  });
});
