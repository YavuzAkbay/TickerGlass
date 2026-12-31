/** Frames for the order flow unit tests. */
import type { BookFrame, FlowSource, StatusFrame, VenueStatus } from './api';

export const venue = (id: string, over: Partial<VenueStatus> = {}): VenueStatus => ({
  id,
  name: id[0]!.toUpperCase() + id.slice(1),
  state: 'live',
  pair: 'BTC/USD',
  converted: false,
  ...over,
});

export const statusFrame = (over: Partial<StatusFrame> = {}): StatusFrame => ({
  type: 'status',
  symbol: 'BTC-USD',
  kind: 'crypto',
  source: null,
  capabilities: { depth: true, trades: true },
  venues: [venue('binance', { pair: 'BTC/USDT', converted: true }), venue('kraken')],
  ...over,
});

export const bookFrame = (over: Partial<BookFrame> = {}): BookFrame => ({
  type: 'book',
  symbol: 'BTC-USD',
  t: 1_700_000_000_000,
  step: 10,
  steps: [1, 10, 100],
  venues: ['binance', 'kraken'],
  bids: [
    [63990, 1.5, 3, 1],
    [63980, 2, 1, 0],
  ],
  asks: [
    [64000, 0.5, 3, 1],
    [64010, 1, 2, 1],
  ],
  best: {
    bid: { price: 63999.5, size: 0.4, venue: 'binance' },
    ask: { price: 64000.1, size: 0.2, venue: 'kraken' },
  },
  spread: { value: 0.1, venue: 'kraken' },
  mid: 63999.8,
  imbalance: 0.25,
  share: { binance: 0.75, kraken: 0.25 },
  ...over,
});

export const flowSource = (over: Partial<FlowSource> = {}): FlowSource => ({
  id: 'schwab',
  name: 'Schwab',
  description: 'NYSE and Nasdaq books.',
  capabilities: { depth: true, trades: false },
  fields: [
    {
      name: 'app_key',
      env: 'SECRET_ENV_NAME',
      label: 'App key',
      secret: true,
      required: true,
      set: true,
      value: 'never-shown',
      source: 'app',
    },
  ],
  login: { state: 'needed', url: 'https://login.example.com/x', expiresAt: null },
  configured: true,
  active: false,
  shared: false,
  tested: false,
  terms: null,
  ...over,
});
