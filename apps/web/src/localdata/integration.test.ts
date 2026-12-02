/** `LOCAL:` symbols in the rest of the app, and what an import or delete refreshes. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChartSession } from '../chart/session';
import { classifyQuery } from '../compare/ExpressionRow';
import { matchesTab } from '../dialogs/symbolSearch';
import { QuoteStream, type SocketLike } from '../quotes/stream';
import { useQuoteStore } from '../quotes/store';
import { normalizeSymbol } from '../store/app';
import { useChartStore } from '../store/chart';
import { parseTxt, toTradingViewSymbol, toYahooSymbol } from '../watchlist/model';
import { validSymbol } from '../watchlist/store';
import { localDataEpoch } from './epoch';
import { chartReads, refreshLocalSymbol } from './refresh';

const forgetSymbol = vi.hoisted(() => vi.fn());
vi.mock('../chart/feed', () => ({ feed: { forgetSymbol }, replayFeed: { epoch: 0 } }));

describe('LOCAL: symbols in the app', () => {
  it('are valid watchlist symbols, unlike other uses of a colon', () => {
    expect(validSymbol(' local:acme ')).toBe('LOCAL:ACME');
    expect(validSymbol('NASDAQ:AAPL')).toBeNull();
    expect(validSymbol('LOCAL:A..B')).toBeNull();
    expect(validSymbol(`LOCAL:${'A'.repeat(27)}`)).toBeNull();
    expect(validSymbol('LOCAL:A/LOCAL:B')).toBeNull(); // an expression
  });

  it('survive a watchlist text import, with their prefix', () => {
    const r = parseTxt('NASDAQ:AAPL,local:acme,LOCAL:BRK.B,LOCAL:ES1!');
    expect(r.items.map((i) => (i.type === 'symbol' ? i.symbol : i.title))).toEqual([
      'AAPL',
      'LOCAL:ACME',
      'LOCAL:BRK.B',
    ]);
    expect(r.unmapped).toEqual([]);
    expect(r.skipped).toBe(1);
    expect(toYahooSymbol('LOCAL:ACME')).toBe('LOCAL:ACME');
  });

  it('are written to a TradingView list as they are, marked approximate', () => {
    expect(toTradingViewSymbol('LOCAL:ACME.L')).toEqual({
      symbol: 'LOCAL:ACME.L',
      approximate: true,
    });
  });

  it('read as a plain symbol or a formula in the symbol dialogs', () => {
    expect(normalizeSymbol('local:acme')).toBe('LOCAL:ACME');
    expect(classifyQuery('local:acme')).toEqual({ kind: 'plain' });
    expect(classifyQuery('LOCAL:')).toEqual({ kind: 'plain' });
    expect(classifyQuery('local:a/local:b')).toEqual({
      kind: 'expression',
      canonical: 'LOCAL:A/LOCAL:B',
    });
  });

  it('show under the search tab of their type', () => {
    const result = (type: string) => ({ symbol: 'LOCAL:A', name: '', exchange: 'LOCAL', type });
    expect(matchesTab(result('equity'), 'stocks')).toBe(true);
    expect(matchesTab(result('etf'), 'funds')).toBe(true);
    expect(matchesTab(result('crypto'), 'crypto')).toBe(true);
    expect(matchesTab(result('forex'), 'forex')).toBe(true);
    expect(matchesTab(result('index'), 'indices')).toBe(true);
    expect(matchesTab(result('future'), 'futures')).toBe(true);
  });
});

describe('quote stream', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    useQuoteStore.setState({ quotes: {}, missing: {}, error: null });
  });
  afterEach(() => vi.useRealTimers());

  function setup() {
    const sent: unknown[] = [];
    const paths: string[] = [];
    let socket: SocketLike | null = null;
    const stream = new QuoteStream({
      url: 'ws://test/ws',
      createSocket: () => {
        socket = {
          send: (d) => void sent.push(JSON.parse(d)),
          close: () => undefined,
          onopen: null,
          onmessage: null,
          onclose: null,
          onerror: null,
        };
        return socket;
      },
      fetchJson: async <T>(path: string) => {
        paths.push(decodeURIComponent(path));
        return [] as T;
      },
      isVisible: () => true,
      extendedQuotes: () => true,
    });
    return { stream, sent, paths, open: () => socket?.onopen?.() };
  }

  it('polls LOCAL: symbols without subscribing them or asking for extended quotes', async () => {
    const s = setup();
    s.stream.subscribe(['LOCAL:ACME'], { ext: true });
    s.open();
    await vi.advanceTimersByTimeAsync(100);
    expect(s.sent).toEqual([]);
    expect(s.paths).toEqual(['/quotes?symbols=LOCAL:ACME']);
    s.stream.dispose();
  });

  it('forgets a quote and asks again while subscribed', async () => {
    const s = setup();
    s.stream.subscribe(['LOCAL:ACME']);
    await vi.advanceTimersByTimeAsync(100);
    useQuoteStore.setState({ missing: { 'LOCAL:ACME': true } });
    s.stream.forget('LOCAL:ACME');
    expect(useQuoteStore.getState().missing).toEqual({});
    await vi.advanceTimersByTimeAsync(100);
    expect(s.paths).toHaveLength(2);
    s.stream.dispose();
  });
});

describe('refreshLocalSymbol', () => {
  function session(symbol: string, compares: string[] = [], external: string | null = null) {
    const reload = vi.fn(async () => undefined);
    const instances = external
      ? [{ id: 'i', type: 'correlation', inputs: { symbol: external } }]
      : [];
    return {
      reload,
      value: {
        chart: { getSymbol: () => symbol, reload },
        compares: { getState: () => ({ items: compares.map((c) => ({ symbol: c })) }) },
        indicators: { getState: () => ({ instances }) },
      } as unknown as ChartSession,
    };
  }

  it('sees the symbol in the chart, its overlays and indicator inputs', () => {
    const reads = (s: { value: ChartSession }) => chartReads(s.value, 'LOCAL:A');
    expect(reads(session('LOCAL:A'))).toBe(true);
    expect(reads(session('LOCAL:A/AAPL'))).toBe(true);
    expect(reads(session('AAPL', ['LOCAL:A']))).toBe(true);
    expect(reads(session('AAPL', [], 'LOCAL:A'))).toBe(true);
    expect(reads(session('LOCAL:AB', ['MSFT'], 'GOOG'))).toBe(false);
  });

  it('forgets the feed caches and reloads only the charts that read the symbol', async () => {
    const hit = session('LOCAL:A');
    const miss = session('AAPL');
    useChartStore.setState({
      sessions: new Map([
        ['a', hit.value],
        ['b', miss.value],
      ]),
    });
    const before = localDataEpoch();
    await refreshLocalSymbol('LOCAL:A');
    expect(forgetSymbol).toHaveBeenCalledWith('LOCAL:A');
    expect(localDataEpoch()).toBeGreaterThan(before);
    expect(hit.reload).toHaveBeenCalledTimes(1);
    expect(miss.reload).not.toHaveBeenCalled();
    useChartStore.setState({ sessions: new Map() });
  });
});
