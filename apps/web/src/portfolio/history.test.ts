import type { PerformancePoint } from '@tickerglass/portfolio';
import { describe, expect, it } from 'vitest';
import { valueCurve } from './history';

const DAY = 86_400;
const point = (day: number, value: number, netFlow: number, benchmark?: number) =>
  ({
    t: day * DAY,
    value,
    netFlow,
    twr: 0,
    ...(benchmark !== undefined ? { benchmark } : {}),
  }) satisfies PerformancePoint;

describe('valueCurve', () => {
  it('grows the start value with the benchmark and adds later flows to it', () => {
    const c = valueCurve(
      [point(1, 1000, 1000, 0), point(2, 1100, 0, 10), point(3, 1700, 500, -1)],
      'All',
    );
    expect(c?.value).toEqual([1000, 1100, 1700]);
    expect(c?.benchmark?.[1]).toBeCloseTo(1100);
    // 1100 x (99 / 110) + 500 deposited that day.
    expect(c?.benchmark?.[2]).toBeCloseTo(1490);
  });

  it('has no benchmark line without one, and no curve for a single day', () => {
    expect(valueCurve([point(1, 1, 1), point(2, 2, 0)], 'All')?.benchmark).toBeNull();
    expect(valueCurve([point(1, 1, 1)], 'All')).toBeNull();
    expect(valueCurve([], '1M')).toBeNull();
  });

  it('starts at the range', () => {
    const c = valueCurve([point(1, 1, 1, 0), point(100, 2, 0, 0), point(101, 3, 0, 0)], '1M');
    expect(c?.times).toEqual([DAY, 100 * DAY, 101 * DAY]);
  });
});
