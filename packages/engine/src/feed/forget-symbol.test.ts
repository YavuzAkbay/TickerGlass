import { describe, expect, it, vi } from 'vitest';
import type { DataFeed, GetBarsRequest, GetBarsResult, SymbolInfo, UTCTimestamp } from '../types';
import { CoalescingFeed } from './coalescing-feed';
import { ExpressionFeed } from './expression-feed';
import { HttpDataFeed } from './http-feed';
import { parseInterval } from './intervals';
import { ReplayFeed } from './replay-feed';
import { ResamplingFeed } from './resampling-feed';

const bars = (close: number): GetBarsResult => ({
  bars: {
    time: Float64Array.of(86_400),
    open: Float64Array.of(close),
    high: Float64Array.of(close),
    low: Float64Array.of(close),
    close: Float64Array.of(close),
    volume: Float64Array.of(0),
  },
  hasMore: false,
});

const info = (symbol: string): SymbolInfo => ({
  symbol,
  name: symbol,
  exchange: 'LOCAL',
  exchangeName: null,
  type: 'equity',
  currency: 'USD',
  timezone: 'UTC',
  session: null,
  priceHint: 2,
  minTick: 0.01,
});

const req = (symbol: string, to?: number): GetBarsRequest => ({
  symbol,
  interval: parseInterval('1D'),
  limit: 10,
  ...(to === undefined ? {} : { to: to as UTCTimestamp }),
});

function inner() {
  let close = 1;
  const getBars = vi.fn(async (_r: GetBarsRequest) => bars(close));
  const resolveSymbol = vi.fn(async (s: string) => info(s));
  const searchSymbols = vi.fn(async () => []);
  const forgetSymbol = vi.fn((_s: string) => undefined);
  const feed: DataFeed = {
    getBars,
    resolveSymbol,
    searchSymbols,
    subscribe: () => () => undefined,
    forgetSymbol,
  };
  return {
    feed,
    getBars,
    resolveSymbol,
    searchSymbols,
    forgetSymbol,
    change: (v: number) => (close = v),
  };
}

describe('forgetSymbol', () => {
  it('makes HttpDataFeed resolve the symbol again', async () => {
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify({ symbol: 'LOCAL:A' })));
    const feed = new HttpDataFeed({ fetchImpl: fetchImpl as unknown as typeof fetch });
    await feed.resolveSymbol('LOCAL:A');
    await feed.resolveSymbol('LOCAL:A');
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    feed.forgetSymbol(' local:a ');
    await feed.resolveSymbol('LOCAL:A');
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it('drops the cached bars and searches of that symbol only', async () => {
    const s = inner();
    const feed = new CoalescingFeed(s.feed, {
      ttlMs: 60_000,
      openEndedTtlMs: 60_000,
      tailRefresh: true,
      searchCache: true,
      now: () => 0,
    });
    await feed.getBars(req('LOCAL:A'));
    await feed.getBars(req('LOCAL:A', 100_000));
    await feed.getBars(req('AAPL'));
    await feed.searchSymbols('A');
    s.change(2);
    feed.forgetSymbol('LOCAL:A');
    expect((await feed.getBars(req('LOCAL:A'))).bars.close[0]).toBe(2);
    expect((await feed.getBars(req('LOCAL:A', 100_000))).bars.close[0]).toBe(2);
    expect((await feed.getBars(req('AAPL'))).bars.close[0]).toBe(1);
    await feed.searchSymbols('A');
    expect(s.searchSymbols).toHaveBeenCalledTimes(2);
    expect(s.forgetSymbol).toHaveBeenCalledWith('LOCAL:A');
  });

  it('does not keep a series fetched before the symbol was forgotten', async () => {
    let finish: (r: GetBarsResult) => void = () => undefined;
    const getBars = vi
      .fn<DataFeed['getBars']>()
      .mockImplementationOnce(() => new Promise((resolve) => (finish = resolve)))
      .mockImplementation(async () => bars(2));
    const feed = new CoalescingFeed({ getBars } as unknown as DataFeed, {
      tailRefresh: true,
      openEndedTtlMs: 0,
      now: () => 0,
    });
    const old = feed.getBars(req('LOCAL:A'));
    feed.forgetSymbol('LOCAL:A');
    finish(bars(1));
    await old;
    await feed.getBars(req('LOCAL:A'));
    // A full page again (the request's own limit), not a tail merged into the old series.
    expect(getBars.mock.calls[1]?.[0].limit).toBe(10);
  });

  it('passes through every wrapper down to the source', async () => {
    const s = inner();
    const resampling = new ResamplingFeed(s.feed);
    const feed = new ReplayFeed(new ExpressionFeed(resampling));
    await feed.resolveSymbol('LOCAL:A/LOCAL:B');
    await feed.resolveSymbol('LOCAL:A');
    expect(s.resolveSymbol).toHaveBeenCalledTimes(2);
    feed.forgetSymbol('LOCAL:A');
    await feed.resolveSymbol('LOCAL:A/LOCAL:B');
    expect(s.resolveSymbol.mock.calls.map((c) => c[0])).toEqual(['LOCAL:A', 'LOCAL:B', 'LOCAL:A']);
    expect(s.forgetSymbol).toHaveBeenCalledWith('LOCAL:A');
  });
});
