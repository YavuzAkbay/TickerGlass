/** `BREADTH:` symbols in the rest of the app (docs/breadth.md). */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { classifyQuery } from '../compare/ExpressionRow';
import { matchesTab } from '../dialogs/symbolSearch';
import { QuoteStream, type SocketLike } from '../quotes/stream';
import { useQuoteStore } from '../quotes/store';
import { normalizeSymbol } from '../store/app';
import { parseTxt, toTradingViewSymbol, toYahooSymbol } from '../watchlist/model';
import { validSymbol } from '../watchlist/store';
import { BREADTH_PREFIX, isBreadthSymbol } from './symbol';

vi.mock('../chart/feed', () => ({ feed: { forgetSymbol: vi.fn() }, replayFeed: { epoch: 0 } }));

describe('BREADTH: symbols in the app', () => {
  it('are recognised by their prefix', () => {
    expect(BREADTH_PREFIX).toBe('BREADTH:');
    expect(isBreadthSymbol('BREADTH:SP500.ABOVE50')).toBe(true);
    expect(isBreadthSymbol('LOCAL:ACME')).toBe(false);
    expect(isBreadthSymbol('AAPL')).toBe(false);
  });

  it('are valid watchlist symbols, unlike other uses of a colon', () => {
    expect(validSymbol(' breadth:sp500.above50 ')).toBe('BREADTH:SP500.ABOVE50');
    expect(validSymbol('BREADTH:NDX100.MCO')).toBe('BREADTH:NDX100.MCO');
    expect(validSymbol('NASDAQ:AAPL')).toBeNull();
    expect(validSymbol('BREADTH:SP500')).toBeNull(); // no metric
    expect(validSymbol('BREADTH:SP-500.ADV')).toBeNull();
    expect(validSymbol('BREADTH:A.B.C')).toBeNull();
    expect(validSymbol(`BREADTH:${'A'.repeat(20)}.ABOVE200`)).toBeNull(); // over 32 characters
    expect(validSymbol('BREADTH:SP500.ADV/BREADTH:SP500.DEC')).toBeNull(); // an expression
  });

  it('survive a watchlist text import, with their prefix', () => {
    const r = parseTxt('NASDAQ:AAPL,breadth:sp500.above50,BREADTH:STOCKS.ADLINE,BREADTH:X');
    expect(r.items.map((i) => (i.type === 'symbol' ? i.symbol : i.title))).toEqual([
      'AAPL',
      'BREADTH:SP500.ABOVE50',
      'BREADTH:STOCKS.ADLINE',
    ]);
    expect(r.unmapped).toEqual([]);
    expect(r.skipped).toBe(1);
    expect(toYahooSymbol('BREADTH:SP500.ADV')).toBe('BREADTH:SP500.ADV');
  });

  it('are written to a TradingView list as they are, marked approximate', () => {
    expect(toTradingViewSymbol('BREADTH:SP500.ADV')).toEqual({
      symbol: 'BREADTH:SP500.ADV',
      approximate: true,
    });
  });

  it('read as a plain symbol or a formula in the symbol dialogs', () => {
    expect(normalizeSymbol('breadth:sp500.above50')).toBe('BREADTH:SP500.ABOVE50');
    expect(classifyQuery('breadth:sp500.above50')).toEqual({ kind: 'plain' });
    expect(classifyQuery('breadth:sp500.adv/breadth:sp500.dec')).toEqual({
      kind: 'expression',
      canonical: 'BREADTH:SP500.ADV/BREADTH:SP500.DEC',
    });
  });

  it('show under the indices search tab', () => {
    const result = { symbol: 'BREADTH:SP500.MCO', name: '', exchange: 'BREADTH', type: 'index' };
    expect(matchesTab(result, 'indices')).toBe(true);
    expect(matchesTab(result, 'all')).toBe(true);
    expect(matchesTab(result, 'stocks')).toBe(false);
  });
});

describe('quote stream', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    useQuoteStore.setState({ quotes: {}, missing: {}, error: null });
  });
  afterEach(() => vi.useRealTimers());

  it('polls BREADTH: symbols without subscribing them or asking for extended quotes', async () => {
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
    stream.subscribe(['BREADTH:SP500.ABOVE50'], { ext: true });
    (socket as SocketLike | null)?.onopen?.();
    await vi.advanceTimersByTimeAsync(100);
    expect(sent).toEqual([]);
    expect(paths).toEqual(['/quotes?symbols=BREADTH:SP500.ABOVE50']);
    stream.dispose();
  });
});
