import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { bookFrame, statusFrame, venue } from './fixtures';
import type { FlowState } from './hooks';

const mock = vi.hoisted(() => ({
  flow: null as unknown,
  symbol: 'BTC-USD',
  admin: true,
  replay: 'off',
  asked: [] as (string | null)[],
}));
vi.mock('../replay/store', () => ({
  useReplayStore: (pick: (s: { status: string }) => unknown) => pick({ status: mock.replay }),
}));
vi.mock('./hooks', () => ({
  useOrderFlow: (symbol: string | null) => {
    mock.asked.push(symbol);
    return mock.flow as FlowState;
  },
}));
vi.mock('../auth/access', () => ({ useIsAdmin: () => mock.admin }));
vi.mock('../store/chartView', () => ({
  useChartView: (pick: (s: { symbol: string }) => unknown) => pick({ symbol: mock.symbol }),
}));

import { droppedVenues, fmtRowPrice, fmtSize, fmtSpread, fmtTime, sizeChoices } from './format';
import { Ladder, withTotals } from './Ladder';
import { hasNoOrderFlow, ladderRows, OrderFlowPanel } from './OrderFlowPanel';
import { Tape } from './Tape';
import { VenueList } from './VenueMenu';

const flow = (over: Partial<FlowState> = {}): FlowState => ({
  connection: 'open',
  status: statusFrame(),
  book: bookFrame(),
  trades: [],
  error: null,
  ...over,
});

const render = (over: Partial<FlowState> = {}) => {
  mock.flow = flow(over);
  return renderToStaticMarkup(<OrderFlowPanel />);
};

beforeEach(() => {
  mock.symbol = 'BTC-USD';
  mock.admin = true;
  mock.replay = 'off';
  mock.asked = [];
});

describe('formatting', () => {
  it('uses the decimals of the grouping', () => {
    expect(fmtRowPrice(64000, 10)).toBe('64,000');
    expect(fmtRowPrice(1.5, 0.05)).toBe('1.50');
    expect(fmtRowPrice(102.5, 2.5)).toBe('102.5');
  });

  it('keeps a converted spread short', () => {
    expect(fmtSpread(0.00998725)).toBe('0.01');
    expect(fmtSpread(0.01)).toBe('0.01');
    expect(fmtSpread(12.5)).toBe('12.50');
  });

  it('does not call a connecting exchange offline', () => {
    expect(droppedVenues([venue('okx'), venue('binance', { state: 'connecting' })])).toBeNull();
  });

  it('keeps dust sizes short and tells time in the chart zone', () => {
    expect(fmtSize(0.00000096)).toBe('<0.0001');
    expect(fmtSize(0.0002)).toBe('0.0002');
    expect(fmtTime(Date.UTC(2026, 0, 1, 10, 50, 21), 'UTC')).toBe('10:50:21');
    expect(fmtTime(Date.UTC(2026, 0, 1, 10, 50, 21), 'America/New_York')).toBe('05:50:21');
  });

  it('offers trade sizes that fit the price', () => {
    expect(sizeChoices(64_000, 0)).toEqual([0.02, 0.2, 2, 20]);
    expect(sizeChoices(null, 5)).toEqual([5]);
  });

  it('names exchanges that dropped out', () => {
    const six = ['binance', 'coinbase', 'kraken', 'okx', 'bybit', 'bitstamp'].map((id) =>
      venue(id, id === 'kraken' ? { state: 'stale' } : {}),
    );
    expect(droppedVenues(six)).toMatchObject({ names: 'Kraken', live: 5, total: 6 });
    expect(droppedVenues([venue('kraken', { state: 'connecting' })])).toBeNull();
    expect(droppedVenues([venue('okx'), venue('bybit', { state: 'off' })])).toBeNull();
  });
});

describe('ladder', () => {
  it('runs a total from the best price', () => {
    expect(withTotals(bookFrame().bids, 5).map((r) => r.total)).toEqual([1.5, 3.5]);
  });

  it('keeps a fixed number of slots a side, asks above bids', () => {
    const html = renderToStaticMarkup(<Ladder book={bookFrame()} rows={5} />);
    expect(html.match(/class="of-row of-row-empty"/g)).toHaveLength(6);
    expect(html.indexOf('64,010')).toBeLessThan(html.indexOf('64,000'));
    expect(html.indexOf('64,000')).toBeLessThan(html.indexOf('63,990'));
    expect(html).toContain('of-bid of-partial');
    expect(html).not.toContain('aria-live');
  });

  it('counts the rows that fit', () => {
    expect(ladderRows(0)).toBe(12);
    expect(ladderRows(450)).toBe(10);
    expect(ladderRows(100)).toBe(5);
  });
});

describe('tape', () => {
  const trades = [
    { id: 2, trade: [1_700_000_001_000, 64000, 2, -1, 'kraken'] as const },
    { id: 1, trade: [1_700_000_000_000, 63999, 0.01, 1, 'binance'] as const },
  ].map((x) => ({ id: x.id, trade: [...x.trade] as [number, number, number, 1 | -1, string] }));

  it('says the side in words and filters by size', () => {
    const names = new Map([['kraken', 'Kraken']]);
    const all = renderToStaticMarkup(<Tape trades={trades} minSize={0} names={names} />);
    expect(all).toContain('Sell');
    expect(all).toContain('Buy');
    const big = renderToStaticMarkup(<Tape trades={trades} minSize={1} names={names} />);
    expect(big).not.toContain('Buy');
    const none = renderToStaticMarkup(<Tape trades={trades} minSize={100} names={names} />);
    expect(none).toContain('No recent trade is this large.');
  });
});

describe('panel states', () => {
  it('shows the book with its headline and notes', () => {
    const html = render();
    expect(html).toContain('Best bid');
    expect(html).toContain('Spread 0.10 on Kraken');
    expect(html).toContain('25% more bids');
    expect(html).toContain('USDT prices are converted to USD.');
    expect(html).toContain('Dimmed:');
    expect(html).toContain('2 exchanges');
    expect(html).not.toContain('is offline');
  });

  it('says which exchange is offline', () => {
    const html = render({
      status: statusFrame({
        venues: [venue('binance'), venue('kraken', { state: 'stale' })],
      }),
    });
    expect(html).toContain('Kraken is offline. Totals use 1 of 2 exchanges.');
  });

  it('loads, waits and disconnects without showing old sizes', () => {
    expect(render({ status: null, book: null })).toContain('rs-skel');
    expect(render({ book: null })).toContain('Waiting for the order book');
    const down = render({ connection: 'down' });
    expect(down).toContain('Connection lost');
    expect(down).not.toContain('64,000');
  });

  const none = (reason: 'no_source' | 'not_shared' | 'unsupported') => ({
    status: statusFrame({ kind: 'none', venues: [], reason }),
    book: null,
  });

  it('offers a source to admins only', () => {
    expect(render(none('no_source'))).toContain('Connect a source');
    mock.admin = false;
    const user = render(none('no_source'));
    expect(user).not.toContain('Connect a source');
    expect(user).toContain('Ask your administrator');
  });

  it('explains unshared, unsupported and made-up symbols', () => {
    expect(render(none('not_shared'))).toContain('Not shared with you');
    expect(render(none('unsupported'))).toContain('No order book here');
    mock.symbol = 'LOCAL:FOO';
    expect(render()).toContain('No order book here');
    expect(hasNoOrderFlow('AAPL/MSFT')).toBe(true);
    expect(hasNoOrderFlow('BTC-USD')).toBe(false);
  });

  it('lists every exchange with state and share', () => {
    const html = renderToStaticMarkup(
      <VenueList
        venues={[
          venue('binance', { converted: true }),
          venue('okx', { state: 'unavailable', reason: 'Blocked in your region.' }),
        ]}
        share={{ binance: 1 }}
      />,
    );
    expect(html).toContain('Live · BTC/USD · converted');
    expect(html).toContain('100%');
    expect(html).toContain('Not available');
    expect(html).toContain('Blocked in your region.');
  });
});

describe('replay', () => {
  it('shows no live prices and subscribes to nothing', () => {
    mock.replay = 'paused';
    const html = render();
    expect(html).toContain('Not available in replay');
    expect(html).not.toContain('of-best-bid');
    expect(mock.asked).toEqual([null]);
  });
});
