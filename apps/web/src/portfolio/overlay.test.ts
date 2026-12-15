import { describe, expect, it } from 'vitest';
import type { Transaction } from '../api/portfolio';
import { buildOverlay } from './overlay';

const tx = (patch: Partial<Transaction>): Transaction => ({
  id: 'x',
  portfolioId: 'p',
  kind: 'buy',
  time: '2025-01-02T15:00:00Z',
  symbol: 'AAPL',
  quantity: 1,
  price: 1,
  amount: null,
  fee: 0,
  currency: 'USD',
  note: null,
  source: 'manual',
  externalId: null,
  importBatch: null,
  seq: 0,
  revision: 1,
  createdAt: '',
  updatedAt: '',
  ...patch,
});

const rows = [
  tx({ id: 'b1', quantity: 10, price: 100, time: '2025-01-02T15:00:00Z' }),
  tx({ id: 'b2', quantity: 10, price: 120, time: '2025-02-03T15:00:00Z' }),
  tx({ id: 's1', kind: 'sell', quantity: 5, price: 130, time: '2025-03-03T15:00:00Z' }),
  tx({ id: 'm1', symbol: 'MSFT', quantity: 1, price: 300 }),
];

describe('buildOverlay', () => {
  it('marks buys and sells of the symbol and draws the average cost', () => {
    const o = buildOverlay(rows, 'aapl', 'average', 'USD');
    expect(o.markers.map((m) => [m.id, m.shape, m.position])).toEqual([
      ['s1', 'arrowDown', 'aboveBar'],
      ['b2', 'arrowUp', 'belowBar'],
      ['b1', 'arrowUp', 'belowBar'],
    ]);
    expect(o.markers[2]!.time).toBe(Date.parse('2025-01-02T15:00:00Z') / 1000);
    expect(o.lines).toHaveLength(1);
    expect(o.lines[0]!.price).toBeCloseTo(110);
    expect(o.lines[0]!.label).toContain('15 sh');
  });

  it('uses FIFO when the portfolio does', () => {
    expect(buildOverlay(rows, 'AAPL', 'fifo', 'USD').lines[0]!.price).toBeCloseTo(
      (5 * 100 + 10 * 120) / 15,
    );
  });

  it('leaves out trades after the replay clock', () => {
    const before = Date.parse('2025-02-01T00:00:00Z') / 1000;
    const o = buildOverlay(rows, 'AAPL', 'average', 'USD', before);
    expect(o.markers.map((m) => m.id)).toEqual(['b1']);
    expect(o.lines[0]!.price).toBeCloseTo(100);
  });

  it('scales the line to a sub-unit chart and skips foreign currencies', () => {
    const gb = [tx({ id: 'v', symbol: 'VOD.L', quantity: 100, price: 0.72, currency: 'GBP' })];
    expect(buildOverlay(gb, 'VOD.L', 'fifo', 'GBp').lines[0]!.price).toBeCloseTo(72);
    expect(buildOverlay(gb, 'VOD.L', 'fifo', 'EUR').lines).toEqual([]);
  });

  it('has no line once the position is closed, and nothing for other symbols', () => {
    const closed = [
      ...rows,
      tx({ id: 's2', kind: 'sell', quantity: 15, price: 140, time: '2025-04-01T00:00:00Z' }),
    ];
    expect(buildOverlay(closed, 'AAPL', 'fifo', 'USD').lines).toEqual([]);
    expect(buildOverlay(rows, 'NVDA', 'fifo', 'USD')).toEqual({ markers: [], lines: [] });
  });
});
