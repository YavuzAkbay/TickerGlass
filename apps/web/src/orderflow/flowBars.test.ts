import { FLOW_PARTIAL } from '@tickerglass/indicators';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../api/client';
import {
  barAt,
  barEnds,
  barFor,
  BUSY_MESSAGE,
  MAX_RANGE_S,
  TOO_MANY_REQUESTS_MESSAGE,
  PENDING_RETRY_MS,
  UNAVAILABLE_MESSAGE,
  UNAVAILABLE_RETRY_MS,
  FlowBarsLoader,
  flowUnavailable,
  NO_SOURCE_MESSAGE,
  NO_TRADES_MESSAGE,
  NOT_SHARED_MESSAGE,
  RETRY_MS,
  TAIL_DELAY_MS,
} from './flowBars';
import type { FlowBarsQuery, FlowBars } from './api';
import { fakeFlow, flowBars } from './test-stream';

const T = 1_800_000_000; // a minute start

const flush = () => vi.advanceTimersByTimeAsync(0);

function load(
  answer: (q: FlowBarsQuery) => FlowBars | Promise<FlowBars>,
  opts: { times?: number[]; span?: number; now?: number; venues?: 'all' | 'binance' } = {},
) {
  const flow = fakeFlow(answer);
  const span = opts.span ?? 300;
  const time = opts.times ?? [T, T + 300, T + 600];
  flow.clock.now = opts.now ?? T + 620;
  const changed: number[] = [];
  const statuses: (string | null)[] = [];
  const loader: FlowBarsLoader = new FlowBarsLoader({
    deps: flow.deps,
    symbol: 'BTC-USD',
    interval: '5m',
    span,
    times: {
      get length() {
        return time.length;
      },
      time,
    },
    venues: opts.venues ?? 'all',
    onData: (from) => changed.push(from),
    onStatus: () => statuses.push(loader?.problem ?? null),
  });
  const at = (i: number) => {
    const c = loader.columns(0, time.length);
    return { buy: c.buy[i], sell: c.sell[i], coverage: c.coverage[i] };
  };
  return { flow, loader, time, changed, statuses, at };
}

/** Three 5-minute bars: the last one holds 10 bought, 4 sold so far. */
const history = () =>
  flowBars({
    t: [T, T + 300, T + 600],
    buy: [1, 2, 10],
    sell: [3, 4, 4],
    coverage: [3, 1, 3],
    partial: [0, 1, 1],
  });

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe('barAt', () => {
  it('finds the bar that started at or before a time', () => {
    const times = { length: 3, time: [10, 20, 30] };
    expect([5, 10, 19, 30, 99].map((t) => barAt(times, t))).toEqual([-1, 0, 0, 2, 2]);
  });
});

describe('barFor', () => {
  const DAY = 86_400;
  const midnight = Math.floor(T / DAY) * DAY;

  it("matches a day by its date when the chart's bar opens later than midnight", () => {
    const open = 13.5 * 3600;
    const times = { length: 2, time: [midnight - DAY + open, midnight + open] };
    expect(barFor(times, midnight, DAY)).toBe(1);
    // Trading before the open still belongs to that day.
    expect(barFor(times, midnight + 9 * 3600, DAY)).toBe(1);
    expect(barFor(times, midnight + 2 * DAY, DAY)).toBe(-1);
  });

  it('matches intraday rows by time', () => {
    const times = { length: 2, time: [T, T + 300] };
    expect([T - 60, T + 299, T + 300, T + 600].map((t) => barFor(times, t, 300))).toEqual([
      -1, 0, 1, -1,
    ]);
  });
});

describe('alignment', () => {
  it('places rows by bar open time and leaves bars without data blank', async () => {
    const s = load(
      () => flowBars({ t: [T + 300], buy: [2], sell: [4], coverage: [1], partial: [0] }),
      { times: [T, T + 300, T + 600] },
    );
    expect(s.loader.loading).toBe(true);
    await flush();
    expect(s.loader.loading).toBe(false);
    expect(s.at(0)).toEqual({ buy: NaN, sell: NaN, coverage: 0 });
    expect(s.at(1)).toEqual({ buy: 2, sell: 4, coverage: 1 });
    expect(s.flow.queries[0]).toMatchObject({ symbol: 'BTC-USD', from: T, venues: 'all' });
  });

  it('keeps one bit per exchange even when a later answer orders them differently', async () => {
    const s = load(
      (q) =>
        q.to === undefined
          ? flowBars({ t: [T + 300], buy: [1], sell: [1], coverage: [1], partial: [0] })
          : flowBars({
              venues: ['kraken', 'binance'],
              t: [T],
              buy: [1],
              sell: [1],
              coverage: [2], // binance
              partial: [0],
            }),
      { times: [T + 300] },
    );
    await flush();
    s.time.unshift(T);
    s.loader.sync();
    await flush();
    expect(s.flow.queries[1]).toMatchObject({ from: T, to: T + 300 });
    expect(s.at(0).coverage).toBe(1);
    expect(s.at(1).coverage).toBe(1);
  });

  it('asks for older history once when older bars appear', async () => {
    const s = load(history);
    await flush();
    s.loader.sync();
    await flush();
    expect(s.flow.queries).toHaveLength(1);
    s.time.unshift(T - 300);
    s.loader.sync();
    s.loader.sync();
    await flush();
    expect(s.flow.queries).toHaveLength(2);
    expect(s.flow.queries[1]).toMatchObject({ from: T - 300, to: T });
  });
});

describe('the running bar', () => {
  it('replaces the running minute and never counts it twice', async () => {
    const s = load(history);
    // The socket has spoken about minute T+600 before the answer arrives.
    s.flow.bars({ t: T + 600, buy: { binance: 6 }, sell: { binance: 2 } });
    await flush();
    expect(s.at(2)).toMatchObject({ buy: 10, sell: 4 });
    s.flow.bars({ t: T + 600, buy: { binance: 8 }, sell: { binance: 3 } });
    expect(s.at(2)).toMatchObject({ buy: 12, sell: 5 });
    s.flow.bars({ t: T + 600, buy: { binance: 8 }, sell: { binance: 3 } });
    expect(s.at(2)).toMatchObject({ buy: 12, sell: 5 });
    expect(s.changed.at(-1)).toBe(T + 600);
    // Minute rolls over: the finished one stays, the new one adds.
    s.flow.bars({ t: T + 660, buy: { binance: 1 }, sell: { binance: 1 } });
    expect(s.at(2)).toMatchObject({ buy: 13, sell: 6 });
  });

  it('takes the first frame as what an earlier answer already holds', async () => {
    const s = load(history);
    await flush();
    expect(s.at(2)).toMatchObject({ buy: 10, sell: 4 });
    s.flow.bars({ t: T + 600, buy: { binance: 6 }, sell: { binance: 2 } });
    expect(s.at(2)).toMatchObject({ buy: 10, sell: 4 });
    s.flow.bars({ t: T + 600, buy: { binance: 7 }, sell: { binance: 2 } });
    expect(s.at(2)).toMatchObject({ buy: 11, sell: 4 });
  });

  it('keeps an exchange that stops reporting during the minute', async () => {
    const s = load(() => flowBars(), { times: [T + 600] });
    await flush();
    s.flow.bars({ t: T + 600, buy: { binance: 5, kraken: 2 }, sell: { binance: 1, kraken: 1 } });
    s.flow.bars({ t: T + 600, buy: { binance: 6 }, sell: { binance: 1 } });
    expect(s.at(0)).toEqual({ buy: 8, sell: 2, coverage: 3 });
  });

  it('counts only Binance when only Binance is asked for', async () => {
    const s = load(() => flowBars({ venues: ['binance'] }), {
      times: [T + 600],
      venues: 'binance',
    });
    await flush();
    s.flow.bars({ t: T + 600, buy: { binance: 5, kraken: 2 }, sell: {} });
    expect(s.at(0)).toEqual({ buy: 5, sell: 0, coverage: 1 });
  });

  it('asks for the tail again after a minute rolled over, and the answer wins', async () => {
    let rows = history();
    const s = load(() => rows);
    await flush();
    s.flow.bars({ t: T + 600, buy: { binance: 6 }, sell: { binance: 2 } });
    rows = flowBars({ t: [T + 600], buy: [20], sell: [9], coverage: [3], partial: [1] });
    s.flow.clock.now = T + 663;
    s.flow.bars({ t: T + 660, buy: { binance: 1 }, sell: { binance: 1 } });
    await vi.advanceTimersByTimeAsync(TAIL_DELAY_MS);
    expect(s.flow.queries.at(-1)).toMatchObject({ from: T + 600 });
    // 20 from the answer, which already holds the 1 of the running minute.
    expect(s.at(2)).toMatchObject({ buy: 20, sell: 9 });
    s.flow.bars({ t: T + 660, buy: { binance: 3 }, sell: { binance: 1 } });
    expect(s.at(2)).toMatchObject({ buy: 22, sell: 9 });
  });

  it('forgets the socket when it drops and refetches when it is back', async () => {
    const s = load(history);
    await flush();
    s.flow.bars({ t: T + 600, buy: { binance: 6 }, sell: { binance: 2 } });
    s.flow.bars({ t: T + 600, buy: { binance: 9 }, sell: { binance: 2 } });
    expect(s.at(2).buy).toBe(13);
    s.flow.connection('paused');
    expect(s.at(2).buy).toBe(10);
    expect(s.flow.queries).toHaveLength(1);
    s.flow.connection('open');
    expect(s.flow.queries.at(-1)).toMatchObject({ from: T + 600 });
    await flush();
    expect(s.at(2).buy).toBe(10);
  });
});

describe('problems', () => {
  const api = (status: number, code: string) =>
    Promise.reject(new ApiError('nope', status, { code }));

  it('says why there is nothing', async () => {
    const a = load(() => api(404, 'no_source'));
    const b = load(() => api(501, 'no_trades'));
    await flush();
    expect(a.loader.problem).toBe(NO_SOURCE_MESSAGE);
    expect(b.loader.problem).toBe(NO_TRADES_MESSAGE);
    expect(a.statuses.at(-1)).toBe(NO_SOURCE_MESSAGE);
    a.flow.status({ kind: 'none', reason: 'not_shared' });
    expect(a.loader.problem).toBe(NOT_SHARED_MESSAGE);
  });

  it('retries after other errors, and keeps data it already has', async () => {
    let fail = true;
    const s = load(() => (fail ? Promise.reject(new Error('offline')) : history()));
    await flush();
    expect(s.loader.problem).toBe('Could not load order flow data: offline');
    expect(s.at(0).buy).toBeNaN();
    fail = false;
    await vi.advanceTimersByTimeAsync(RETRY_MS);
    expect(s.loader.problem).toBeNull();
    expect(s.at(0).buy).toBe(1);
    fail = true;
    s.flow.connection('down');
    s.flow.connection('open');
    await flush();
    expect(s.loader.problem).toBeNull();
    expect(s.at(0).buy).toBe(1);
  });

  it('knows where order flow cannot exist', () => {
    expect(flowUnavailable('BTC-USD', false, false)).toBeNull();
    for (const [symbol, replay, brick, word] of [
      ['BTC-USD', true, false, 'replay'],
      ['BTC-USD', false, true, 'chart type'],
      ['LOCAL:MINE', false, false, 'LOCAL:'],
      ['BREADTH:SPX', false, false, 'BREADTH:'],
      ['STATS:EU:CPI', false, false, 'STATS:'],
      ['AAPL/MSFT', false, false, 'expressions'],
    ] as const)
      expect(flowUnavailable(symbol, replay, brick)).toContain(word);
  });
});

describe('monthly bars', () => {
  const at = (month: number, day: number, hour = 0) => Date.UTC(2026, month - 1, day, hour) / 1000;
  const month = 30 * 86_400;

  it('end at the next calendar boundary', () => {
    expect(barEnds('1M', month)(at(12, 1))).toBe(Date.UTC(2027, 0, 1) / 1000);
    expect(barEnds('3M', 3 * month)(at(10, 1))).toBe(Date.UTC(2027, 0, 1) / 1000);
    expect(barEnds('1h', 3600)(100)).toBe(3700);
  });

  it('hold the last day of a long month', () => {
    const times = { length: 2, time: [at(11, 1), at(12, 1, 13)] };
    expect(barFor(times, at(12, 31), month, barEnds('1M', month))).toBe(1);
    const quarters = { length: 1, time: [at(10, 1)] };
    expect(barFor(quarters, at(12, 31), 3 * month, barEnds('3M', 3 * month))).toBe(0);
  });
});

describe('a server that cannot answer in full', () => {
  const busy = () => Promise.reject(new ApiError('busy', 503, { code: 'temporarily_unavailable' }));

  it('retries a brief outage with growing waits and keeps what is loaded', async () => {
    let down = true;
    const s = load(() => (down ? busy() : history()));
    await flush();
    expect(s.loader.problem).toBe(UNAVAILABLE_MESSAGE);
    await vi.advanceTimersByTimeAsync(UNAVAILABLE_RETRY_MS[0]);
    await vi.advanceTimersByTimeAsync(UNAVAILABLE_RETRY_MS[1]);
    expect(s.flow.queries).toHaveLength(3);
    down = false;
    await vi.advanceTimersByTimeAsync(UNAVAILABLE_RETRY_MS[2]);
    expect(s.loader.problem).toBeNull();
    down = true;
    s.flow.connection('down');
    s.flow.connection('open');
    await flush();
    expect(s.loader.problem).toBeNull();
    expect(s.at(0).buy).toBe(1);
    // The failed tail is what is asked for again.
    down = false;
    const before = s.flow.queries.length;
    await vi.advanceTimersByTimeAsync(UNAVAILABLE_RETRY_MS[0]);
    expect(s.flow.queries.length).toBe(before + 1);
    expect(s.flow.queries.at(-1)).not.toHaveProperty('to');
  });

  it('runs a tail refetch that came in during the first load', async () => {
    let answer: (v: FlowBars) => void = () => {};
    let first = true;
    const s = load(() => {
      if (!first) return history();
      first = false;
      return new Promise<FlowBars>((resolve) => (answer = resolve));
    });
    s.flow.connection('down');
    s.flow.connection('open');
    expect(s.flow.queries).toHaveLength(1);
    answer(history());
    await flush();
    expect(s.flow.queries).toHaveLength(2);
    expect(s.flow.queries[1]).not.toHaveProperty('to');
  });

  it('asks again while history is still filling in, then stops', async () => {
    let pending = true;
    const s = load(() => ({ ...history(), pending }));
    await flush();
    expect(s.loader.pending).toBe(true);
    await vi.advanceTimersByTimeAsync(PENDING_RETRY_MS[0]);
    await vi.advanceTimersByTimeAsync(PENDING_RETRY_MS[1]);
    expect(s.flow.queries).toHaveLength(3);
    expect(s.flow.queries[2]).toEqual(s.flow.queries[0]);
    pending = false;
    await vi.advanceTimersByTimeAsync(PENDING_RETRY_MS[2]);
    expect(s.loader.pending).toBe(false);
    await vi.advanceTimersByTimeAsync(120_000);
    expect(s.flow.queries).toHaveLength(4);
    expect(s.at(0).buy).toBe(1);
    expect(s.at(0).coverage! & FLOW_PARTIAL).toBe(0);
  });

  it('marks unfinished bars as partial while history fills in', async () => {
    const a = history();
    const s = load(() => ({ ...a, pending: true, partial: a.t.map(() => 1 as const) }));
    await flush();
    expect(s.at(0).coverage! & FLOW_PARTIAL).toBe(FLOW_PARTIAL);
  });

  it('gives up on history that never finishes', async () => {
    const s = load(() => ({ ...history(), pending: true }));
    await vi.advanceTimersByTimeAsync(600_000);
    expect(s.flow.queries).toHaveLength(PENDING_RETRY_MS.length + 1);
    expect(s.loader.pending).toBe(false);
  });

  it('says when the server streams too much, and refetches once it answers again', async () => {
    const s = load(history);
    await flush();
    const error = (code: string | null) =>
      s.flow
        .live()
        .forEach((x) => x.handlers.onError?.(code ? { type: 'error', code, message: 'x' } : null));
    error('too_many_active');
    expect(s.loader.problem).toBe(BUSY_MESSAGE);
    error(null);
    expect(s.loader.problem).toBeNull();
    expect(s.flow.queries).toHaveLength(2);
  });
});

describe('server limits on history', () => {
  it('keeps what is loaded and retries after too_many_requests', async () => {
    let refuse = true;
    const s = load(() =>
      refuse ? Promise.reject(new ApiError('x', 429, { code: 'too_many_requests' })) : history(),
    );
    await flush();
    expect(s.loader.problem).toBe(TOO_MANY_REQUESTS_MESSAGE);
    refuse = false;
    await vi.advanceTimersByTimeAsync(UNAVAILABLE_RETRY_MS[0]);
    expect(s.loader.problem).toBeNull();
  });

  it('pages back past the longest range of one request', async () => {
    const day = 86_400;
    const now = 1000 * day;
    const times = Array.from({ length: 1000 }, (_, i) => i * day);
    const s = load(() => ({ ...history(), t: [], buy: [], sell: [], coverage: [], partial: [] }), {
      times,
      span: day,
      now,
    });
    for (let i = 0; i < 10; i++) await flush();
    const asked = s.flow.queries;
    expect(asked.length).toBeGreaterThan(1);
    expect(asked.length).toBeLessThanOrEqual(4);
    expect(asked[1]!.to).toBe(Math.ceil(now) - MAX_RANGE_S);
  });
});

describe('a cold first answer', () => {
  it('is still loading, not empty, while history is on its way', async () => {
    let cold = true;
    const empty = { t: [], buy: [], sell: [], coverage: [], partial: [] };
    const s = load(() => (cold ? { ...history(), ...empty, pending: true } : history()));
    await flush();
    expect(s.loader.pending).toBe(true);
    expect(s.loader.problem).toBeNull();
    cold = false;
    await vi.advanceTimersByTimeAsync(PENDING_RETRY_MS[0]);
    expect(s.at(0).buy).toBe(1);
    expect(s.loader.pending).toBe(false);
  });
});
