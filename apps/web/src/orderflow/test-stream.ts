/** A hand-driven stand-in for the flow socket and the history route, for unit tests. */
import type { BarsFrame, FlowBars, FlowBarsQuery, StatusFrame } from './api';
import type { FlowDeps } from './flowBars';
import type { FlowConnection, FlowHandlers, FlowWant } from './stream';

export interface FakeSubscription {
  symbol: string;
  want: FlowWant;
  handlers: FlowHandlers;
  released: boolean;
}

export function fakeFlow(answer: (q: FlowBarsQuery) => FlowBars | Promise<FlowBars>) {
  const subs: FakeSubscription[] = [];
  const queries: FlowBarsQuery[] = [];
  const clock = { now: 0 };
  const live = () => subs.filter((s) => !s.released);
  const deps: FlowDeps = {
    now: () => clock.now,
    fetchBars: (q) => {
      queries.push(q);
      return new Promise<FlowBars>((resolve) => resolve(answer(q)));
    },
    stream: {
      subscribe: (symbol, want, handlers) => {
        const sub = { symbol, want, handlers, released: false };
        subs.push(sub);
        handlers.onConnection?.('open');
        return {
          update: (next) => {
            sub.want = next;
          },
          release: () => {
            sub.released = true;
          },
        };
      },
    },
  };
  return {
    deps,
    subs,
    queries,
    clock,
    live,
    bars: (frame: Partial<BarsFrame> & { t: number }) =>
      live().forEach((s) =>
        s.handlers.onBars?.({
          type: 'bars',
          symbol: s.symbol,
          buy: {},
          sell: {},
          step: 0,
          levels: [],
          ...frame,
        }),
      ),
    status: (frame: Partial<StatusFrame>) =>
      live().forEach((s) =>
        s.handlers.onStatus?.({
          type: 'status',
          symbol: s.symbol,
          kind: 'crypto',
          source: null,
          capabilities: { depth: true, trades: true },
          venues: [],
          ...frame,
        }),
      ),
    connection: (state: FlowConnection) => live().forEach((s) => s.handlers.onConnection?.(state)),
  };
}

export const flowBars = (over: Partial<FlowBars> = {}): FlowBars => ({
  symbol: 'BTC-USD',
  interval: '1m',
  t: [],
  buy: [],
  sell: [],
  coverage: [],
  partial: [],
  venues: ['binance', 'kraken'],
  levelsFrom: null,
  capabilities: { depth: true, trades: true },
  ...over,
});
