import { describe, expect, it } from 'vitest';
import {
  bestFirst,
  holdOrder,
  LABEL_H,
  layoutDayChart,
  outlierCap,
  shortSymbol,
  type DayLayout,
} from './layout';

const lay = (values: number[], width = 1000, height = 140): DayLayout =>
  layoutDayChart({ values, labelChars: 4, valueChars: 6, width, height });

/** Every column, its value and its ticker stay inside the plot. */
function expectInside(layout: DayLayout, values: number[], height = 140) {
  layout.columns.forEach((c, i) => {
    const up = values[i]! >= 0;
    const valueRoom = layout.showValues ? LABEL_H : 0;
    expect(c.y - (up ? valueRoom : 0)).toBeGreaterThanOrEqual(-1e-6);
    expect(c.y + c.height + (up ? 0 : valueRoom)).toBeLessThanOrEqual(height + 1e-6);
  });
}

describe('shortSymbol', () => {
  it('drops the quote currency and the data source markers', () => {
    expect(['BTC-USD', 'GC=F', 'EURUSD=X', '^GSPC', 'BRK-B', 'AAPL'].map(shortSymbol)).toEqual([
      'BTC',
      'GC',
      'EURUSD',
      'GSPC',
      'BRK-B',
      'AAPL',
    ]);
  });
});

describe('order', () => {
  const values: Record<string, number> = { A: -1, B: 3, C: 3 };
  it('puts the best first and leaves out symbols without a value', () => {
    expect(bestFirst(['A', 'C', 'X', 'B'], (s) => values[s])).toEqual(['B', 'C', 'A']);
  });
  it('holds an order, drops what left and appends what came', () => {
    expect(holdOrder(['A', 'Z', 'B'], ['B', 'C', 'A'])).toEqual(['A', 'B', 'C']);
    expect(holdOrder(null, ['B', 'A'])).toEqual(['B', 'A']);
  });
});

describe('layoutDayChart', () => {
  it('uses the whole height when everything is down', () => {
    const values = [-1, -2, -4];
    const layout = lay(values);
    expect(layout.zero).toBe(LABEL_H);
    expect(layout.columns[2]!.y + layout.columns[2]!.height).toBeCloseTo(140 - LABEL_H);
    expectInside(layout, values);
  });

  it('puts the zero line at the bottom when everything is up, tickers under it', () => {
    const layout = lay([3, 1]);
    expect(layout.zero).toBeCloseTo(140 - LABEL_H);
    expect(layout.columns[0]!.y).toBeCloseTo(LABEL_H);
  });

  it('grows both ways from zero', () => {
    const values = [2, 0, -1];
    const layout = lay(values);
    const [up, flat, down] = layout.columns;
    expect(up!.y + up!.height).toBeCloseTo(layout.zero);
    expect(flat!.height).toBe(2);
    expect(down!.y).toBeCloseTo(layout.zero);
    expectInside(layout, values);
  });

  it('caps the column width and keeps the group on the left', () => {
    const { columns, pitch } = lay([1, -1, 2, -2, 3, -3, 4, -4]);
    expect(columns[0]).toMatchObject({ x: 0, width: 56 });
    expect(pitch).toBe(64);
  });

  it('drops values first, then tickers, as columns get thinner', () => {
    const at = (n: number) => lay(Array.from({ length: n }, (_, i) => (i % 5) - 2));
    expect([at(8).showLabels, at(8).showValues]).toEqual([true, true]);
    expect([at(30).showLabels, at(30).showValues]).toEqual([true, false]);
    expect([at(60).showLabels, at(60).showValues]).toEqual([false, false]);
  });

  it('becomes a 2px histogram for 200 symbols that fits the width', () => {
    const layout = lay(
      Array.from({ length: 250 }, (_, i) => (i % 9) - 4),
      800,
    );
    expect(layout.columns.every((c) => c.width <= 2)).toBe(true);
    expect(layout.columns.at(-1)!.x + 2).toBeLessThanOrEqual(800);
  });

  it('cuts an outlier short instead of flattening the rest', () => {
    const layout = lay([40, 1, 0.5]);
    expect(layout.columns.map((c) => c.clamped)).toEqual([true, false, false]);
    expect(layout.columns[0]!.height / layout.columns[1]!.height).toBeCloseTo(outlierCap([1]));
  });

  it('handles a flat and an empty list', () => {
    expect(lay([0, 0]).zero).toBe(70);
    expect(lay([]).columns).toEqual([]);
  });
});
