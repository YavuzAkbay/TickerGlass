import { describe, expect, it } from 'vitest';
import { axisOf, fraction, placeLabels, valueAt } from './plot';

describe('plot axes', () => {
  it('pads a linear domain and goes logarithmic over a wide positive span', () => {
    const linear = axisOf([0, 100]);
    expect(linear.log).toBe(false);
    expect([linear.min, linear.max]).toEqual([-4, 104]);
    const log = axisOf([1e9, 3e12]);
    expect(log.log).toBe(true);
    expect(valueAt(log, fraction(log, 5e10))).toBeCloseTo(5e10, -3);
  });
  it('gives a single value or none some room', () => {
    for (const values of [[5, 5], [0], []]) {
      const a = axisOf(values);
      expect(a.max).toBeGreaterThan(a.min);
    }
  });
});

describe('placeLabels', () => {
  it('flips to the left and then drops a label instead of letting two collide', () => {
    const dot = (symbol: string, x: number, y: number) => ({ symbol, x, y, r: 4 });
    const labels = placeLabels(
      [dot('AAA', 100, 50), dot('BBB', 100, 50), dot('CCC', 100, 50), dot('DDD', 100, 90)],
      300,
    );
    expect(labels.map((l) => [l.symbol, l.anchor])).toEqual([
      ['AAA', 'start'],
      ['BBB', 'end'],
      ['DDD', 'start'],
    ]);
  });
  it('keeps labels inside the plot', () => {
    expect(placeLabels([{ symbol: 'EDGE', x: 295, y: 10, r: 4 }], 300)[0]?.anchor).toBe('end');
  });
});
