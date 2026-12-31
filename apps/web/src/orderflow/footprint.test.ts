import type { FootprintData } from '@tickerglass/engine';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FlowBars, FlowBarsQuery } from './api';
import { DEBOUNCE_MS, FootprintFeed, MAX_CACHED_BARS, mergeLevels } from './footprint';
import { fakeFlow, flowBars } from './test-stream';

const T = 1_800_000_000;
const flush = () => vi.advanceTimersByTimeAsync(0);

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

/** An answer with one row at 100 for every minute asked about. */
const answer =
  (times: number[], step = 10) =>
  (q: FlowBarsQuery): FlowBars => {
    const t = times.filter((x) => x >= q.from! && x <= (q.to ?? Infinity));
    return flowBars({
      t,
      buy: t.map(() => 1),
      sell: t.map(() => 1),
      coverage: t.map(() => 1),
      partial: t.map(() => 0),
      levels: { step: Math.max(q.step ?? step, step), rows: t.map(() => [[100, 1, 2]]) },
      levelsFrom: times[0]!,
    });
  };

function feed(
  opts: { bars?: number; rowSize?: number; view?: [number, number]; span?: number } = {},
) {
  const span = opts.span ?? 60;
  const n = opts.bars ?? 500;
  const times = Array.from({ length: n }, (_, i) => T + i * span);
  const flow = fakeFlow(answer(times));
  flow.clock.now = times[n - 1]! + span / 2;
  const view = { from: opts.view?.[0] ?? n - 50, to: opts.view?.[1] ?? n - 1 };
  const shown: (FootprintData | null)[] = [];
  const f = new FootprintFeed({
    deps: flow.deps,
    symbol: 'BTC-USD',
    interval: span === 60 ? '1m' : '1D',
    span,
    times: { length: n, time: times },
    rowSize: opts.rowSize ?? 0,
    visible: () => ({ from: times[view.from]!, to: times[view.to]! }),
    onData: (d) => shown.push(d),
    onStatus: () => {},
  });
  const move = async (from: number, to: number) => {
    view.from = from;
    view.to = to;
    f.sync();
    await vi.advanceTimersByTimeAsync(DEBOUNCE_MS);
  };
  return { flow, f, times, shown, move, rows: (i: number) => shown.at(-1)!.bars.get(times[i]!) };
}

describe('mergeLevels', () => {
  it('groups rows into buckets of the row size', () => {
    expect(
      mergeLevels(
        [
          {
            rows: [
              [100, 1, 0],
              [110, 2, 1],
              [150, 1, 1],
            ],
          },
          { rows: [[110, 1, 0]] },
        ],
        50,
      ),
    ).toEqual([
      [100, 4, 1],
      [150, 1, 1],
    ]);
  });

  it('keeps decimal prices clean and drops emptied rows', () => {
    expect(
      mergeLevels(
        [{ rows: [[0.3, 2, 1]] }, { rows: [[0.3, 2, 1]], sign: -1 }, { rows: [[0.7, 1, 0]] }],
        0.1,
      ),
    ).toEqual([[0.7, 1, 0]]);
  });
});

describe('FootprintFeed', () => {
  it('asks only for the view and a margin, and again only when it leaves that', async () => {
    const s = feed();
    await flush();
    expect(s.flow.queries).toHaveLength(1);
    expect(s.flow.queries[0]).toMatchObject({ levels: 1, venues: 'all', from: s.times[426] });
    expect(s.shown.at(-1)!.step).toBe(10);
    expect(s.rows(499)).toEqual([[100, 1, 2]]);
    await s.move(440, 489);
    expect(s.flow.queries).toHaveLength(1);
    await s.move(100, 150);
    expect(s.flow.queries).toHaveLength(2);
    expect(s.flow.queries[1]).toMatchObject({ from: s.times[75], to: s.times[175], step: 10 });
  });

  it('asks for the row size the user chose', async () => {
    const s = feed({ rowSize: 100 });
    await flush();
    expect(s.flow.queries[0]).toMatchObject({ step: 100 });
    expect(s.shown.at(-1)!.step).toBe(100);
    s.f.setRowSize(0);
    await flush();
    expect(s.flow.queries[1]).not.toHaveProperty('step');
    expect(s.shown.at(-1)!.step).toBe(10);
  });

  it('adds the live minute to the running bar in a new array only', async () => {
    const s = feed();
    await flush();
    const before = s.rows(499);
    const other = s.rows(498);
    s.flow.bars({ t: s.times[499]!, step: 10, levels: [[100, 1, 2]] });
    // The first frame is what the answer already holds.
    expect(s.rows(499)).toEqual([[100, 1, 2]]);
    s.flow.bars({ t: s.times[499]!, step: 10, levels: [[100, 3, 2], [110, 1, 0]] }); // prettier-ignore
    expect(s.rows(499)).toEqual([
      [100, 3, 2],
      [110, 1, 0],
    ]);
    expect(s.rows(499)).not.toBe(before);
    expect(s.rows(498)).toBe(other);
  });

  it('does not double volume when the rows of a minute shift', async () => {
    const s = feed();
    await flush();
    const t = s.times[499]!;
    const total = () => s.rows(499)!.reduce((sum, [, b, a]) => sum + b + a, 0);
    s.flow.bars({ t, step: 10, levels: [[100, 1, 2]] });
    s.flow.bars({ t, step: 10, levels: [[100, 6, 5]] });
    const before = total();
    // The conversion rate moved: the server's bucket is the next one now.
    s.flow.bars({ t, step: 10, levels: [[110, 6, 5]] });
    expect(total()).toBe(before);
  });

  it('runs a tail refetch that came in during the first load', async () => {
    const s = feed();
    s.flow.connection('down');
    s.flow.connection('open');
    expect(s.flow.queries).toHaveLength(1);
    await flush();
    expect(s.flow.queries).toHaveLength(2);
    expect(s.flow.queries[1]).not.toHaveProperty('to');
  });

  it('asks again when the row size changes while an answer is out', async () => {
    const s = feed();
    s.f.setRowSize(100);
    expect(s.flow.queries).toHaveLength(2);
    await flush();
    expect(s.flow.queries[1]).toMatchObject({ step: 100 });
    expect(s.shown.at(-1)!.step).toBe(100);
  });

  it('drops what is far out of view once it holds too much', async () => {
    const s = feed({ bars: 8000, view: [0, 1300] });
    await flush();
    await s.move(2600, 3900);
    await s.move(5200, 6500);
    expect(s.shown.at(-1)!.bars.size).toBeLessThanOrEqual(MAX_CACHED_BARS);
    expect(s.rows(5200)).toBeDefined();
    expect(s.rows(0)).toBeUndefined();
  });

  it('knows where the price levels begin', async () => {
    const s = feed();
    expect(s.f.levelsFrom).toBeUndefined();
    await flush();
    expect(s.f.levelsFrom).toBe(T);
  });
});

describe('price level reach', () => {
  it('never asks for more than a request gets price levels for, and settles', async () => {
    const day = 86_400;
    const s = feed({ span: day, bars: 100 });
    await flush();
    const first = s.flow.queries[0]!;
    expect((first.to ?? s.times.at(-1)!) - first.from!).toBeLessThanOrEqual(6 * day);
    const before = s.flow.queries.length;
    for (let i = 0; i < 5; i++) {
      s.f.sync();
      await flush();
    }
    expect(s.flow.queries).toHaveLength(before);
  });
});
