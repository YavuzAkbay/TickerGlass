import { describe, expect, it } from 'vitest';
import type { DrawingBarData } from '../drawings/types';
import { computeTpoProfile, tpoLetter, type TpoOptions } from './tpo-profile';

const OPTS: TpoOptions = {
  rowsLayout: 'size',
  rows: 24,
  rowSize: 1,
  valueArea: 70,
  bracket: 30,
  ibBrackets: 2,
};

/** Bars from [seconds after 00:15, low, high]. */
function bars(rows: [number, number, number][]): DrawingBarData {
  const col = (f: (r: [number, number, number]) => number) => rows.map(f);
  return {
    length: rows.length,
    time: col((r) => 900 + r[0]),
    open: col((r) => r[1]),
    high: col((r) => r[2]),
    low: col((r) => r[1]),
    close: col((r) => r[2]),
    volume: col(() => 0),
  };
}

/** 15 minute bars: brackets 0 (two bars), 1 (two bars), 2 and 3. */
const SESSION = bars([
  [0, 10, 11.5],
  [900, 11, 12.5],
  [1800, 11, 11.5],
  [2700, 11.2, 13.5],
  [3600, 11.5, 11.9],
  [5400, 11.1, 12.2],
]);

const run = (b: DrawingBarData, o: Partial<TpoOptions> = {}) =>
  computeTpoProfile(b, 0, b.length - 1, { ...OPTS, ...o })!;

/** One bar per bracket. */
const brackets = (...ranges: [number, number][]) =>
  bars(ranges.map(([l, h], i) => [i * 1800, l, h]));

describe('computeTpoProfile', () => {
  it('marks each row a bracket touches once, counting brackets from the first bar', () => {
    const p = run(SESSION);
    expect([p.start, p.rowSize, p.rows, p.low, p.high]).toEqual([10, 1, 4, 10, 13.5]);
    expect(p.marks).toEqual([[0], [0, 1, 2, 3], [0, 1, 3], [1]]);
    expect(p.totalMarks).toBe(9);
    expect([p.poc, p.maxRow]).toEqual([1, 4]);
  });

  it('numbers brackets by time, so a gap skips numbers', () => {
    const p = run(
      bars([
        [0, 10, 10.5],
        [9000, 10, 10.5],
      ]),
    );
    expect(p.marks).toEqual([[0, 5]]);
  });

  it('uses only the bars of the given range', () => {
    const p = computeTpoProfile(SESSION, 2, 3, OPTS)!;
    expect([p.from, p.to, p.low, p.high]).toEqual([2, 3, 11, 13.5]);
    expect(p.marks).toEqual([[0], [0], [0]]);
  });

  it('breaks a POC tie towards the middle of the range, then downwards', () => {
    // Rows 1 and 3 hold two marks, equally far from the middle.
    expect(run(brackets([0, 4.5], [1.2, 1.8], [3.2, 3.8])).poc).toBe(1);
    // Rows 0 and 3: row 3 is nearer the middle.
    expect(run(brackets([0, 4.5], [0.2, 0.8], [3.2, 3.8])).poc).toBe(3);
  });

  it('grows the value area from the POC until it holds the percentage of marks', () => {
    // 70% of 9 marks: the POC (4) plus the pair above (3 + 1).
    const p = run(SESSION);
    expect([p.val, p.vah]).toEqual([1, 3]);
    const all = run(SESSION, { valueArea: 100 });
    expect([all.val, all.vah]).toEqual([0, 3]);
    const one = run(SESSION, { valueArea: 40 });
    expect([one.val, one.vah]).toEqual([1, 1]);
  });

  it('takes the initial balance from the first brackets', () => {
    expect(run(SESSION).ib).toEqual({ low: 10, high: 13.5 });
    expect(run(SESSION, { ibBrackets: 1 }).ib).toEqual({ low: 10, high: 12.5 });
    expect(run(SESSION, { ibBrackets: 0 }).ib).toBeNull();
  });

  it('puts a price on a row boundary into the row starting there', () => {
    const p = run(brackets([100.1, 100.7], [100.7, 100.75]), { rowSize: 0.1 });
    expect(p.rows).toBe(7);
    expect(p.marks.map((m) => m.length)).toEqual([1, 1, 1, 1, 1, 1, 2]);
  });

  it('honours the row count layout', () => {
    const p = run(SESSION, { rowsLayout: 'count', rows: 7 });
    expect([p.rows, p.rowSize]).toEqual([7, 0.5]);
  });

  it('has one row for a flat session and nothing without prices', () => {
    const flat = run(brackets([5, 5], [5, 5]));
    expect([flat.rows, flat.rowSize, flat.marks]).toEqual([1, 0, [[0, 1]]]);
    expect(computeTpoProfile(brackets([NaN, NaN]), 0, 0, OPTS)).toBeNull();
    expect(computeTpoProfile(bars([]), 0, 0, OPTS)).toBeNull();
  });
});

describe('tpoLetter', () => {
  it('runs A-Z, a-z and repeats', () => {
    expect([0, 25, 26, 51, 52].map(tpoLetter)).toEqual(['A', 'Z', 'a', 'z', 'A']);
  });
});
