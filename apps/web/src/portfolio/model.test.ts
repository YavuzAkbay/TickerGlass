import { describe, expect, it } from 'vitest';
import type { Transaction } from '../api/portfolio';
import { computeLedger, type ValuationRow } from '@tickerglass/portfolio';
import {
  closedPositions,
  filterActivity,
  groupByMonth,
  importBatches,
  newestFirst,
  sortHoldings,
  toTx,
  toTxs,
} from './model';
import { tradePrefill } from './logTrade';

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
  note: 'n',
  source: 'manual',
  externalId: 'e',
  importBatch: null,
  seq: 1,
  revision: 3,
  createdAt: '2025-01-02T15:00:01Z',
  updatedAt: '',
  ...patch,
});

describe('toTx', () => {
  it('keeps only the ledger fields', () => {
    expect(toTx(tx({ id: 'a' }))).toEqual({
      id: 'a',
      kind: 'buy',
      time: '2025-01-02T15:00:00Z',
      symbol: 'AAPL',
      quantity: 1,
      price: 1,
      amount: null,
      fee: 0,
      currency: 'USD',
    });
  });
});

describe('newestFirst', () => {
  it('orders by time descending, then seq descending (not by id)', () => {
    const rows = [
      tx({ id: 'a', time: '2025-01-01T00:00:00Z' }),
      tx({ id: 'z', time: '2025-03-01T00:00:00Z', seq: 1 }),
      tx({ id: 'c', time: '2025-03-01T00:00:00Z', seq: 2 }),
    ];
    expect(newestFirst(rows).map((r) => r.id)).toEqual(['c', 'z', 'a']);
  });
});

describe('filterActivity', () => {
  const rows = [
    tx({ id: 'a', symbol: 'AAPL' }),
    tx({ id: 'b', symbol: 'MSFT', kind: 'sell' }),
    tx({ id: 'c', symbol: null, kind: 'cashIn' }),
  ];
  it('filters by symbol substring and kind', () => {
    expect(filterActivity(rows, { symbol: 'ms', kinds: [] }).map((r) => r.id)).toEqual(['b']);
    expect(filterActivity(rows, { symbol: '', kinds: ['cashIn'] }).map((r) => r.id)).toEqual(['c']);
    expect(filterActivity(rows, { symbol: '', kinds: ['buy', 'sell'] })).toHaveLength(2);
    expect(filterActivity(rows, { symbol: '', kinds: [] })).toHaveLength(3);
  });
});

describe('importBatches', () => {
  it('derives batches from the rows, newest first', () => {
    const rows = [
      tx({ id: 'a', importBatch: 'b1', source: 'import:ibkr', createdAt: '2025-01-01T00:00:00Z' }),
      tx({ id: 'b', importBatch: 'b1', source: 'import:ibkr', createdAt: '2025-01-01T00:00:05Z' }),
      tx({
        id: 'c',
        importBatch: 'b2',
        source: 'import:schwab',
        createdAt: '2025-02-01T00:00:00Z',
      }),
      tx({ id: 'd' }),
    ];
    expect(importBatches(rows)).toEqual([
      { batch: 'b2', source: 'import:schwab', count: 1, createdAt: '2025-02-01T00:00:00Z' },
      { batch: 'b1', source: 'import:ibkr', count: 2, createdAt: '2025-01-01T00:00:05Z' },
    ]);
  });
});

describe('tradePrefill', () => {
  it('uses the symbol currency and live price', () => {
    expect(tradePrefill(' sap.de ', 'EUR', 123.4, 'USD')).toEqual({
      symbol: 'SAP.DE',
      currency: 'EUR',
      price: 123.4,
    });
  });
  it('converts a sub-unit quote currency to its major unit', () => {
    const vod = tradePrefill('VOD.L', 'GBp', 70, 'USD');
    expect(vod).toMatchObject({ symbol: 'VOD.L', currency: 'GBP' });
    expect(vod.price).toBeCloseTo(0.7);
    expect(tradePrefill('X.JO', 'ZAc', 1250, 'USD')).toMatchObject({
      currency: 'ZAR',
      price: 12.5,
    });
    expect(tradePrefill('X.TA', 'ILA', 500, 'USD')).toMatchObject({ currency: 'ILS', price: 5 });
    expect(tradePrefill('VOD.L', 'GBp', null, 'USD')).toEqual({
      symbol: 'VOD.L',
      currency: 'GBP',
      price: null,
    });
  });
  it('trims float noise from the live price', () => {
    expect(tradePrefill('GLSS', 'USD', 193.00653853790826, 'USD').price).toBe(193.0065);
    expect(tradePrefill('X', 'USD', 0.000012345678, 'USD').price).toBe(0.00001234568);
  });
  it('does not trust an unknown currency', () => {
    expect(tradePrefill('X', null, 5, 'EUR')).toEqual({
      symbol: 'X',
      currency: 'EUR',
      price: null,
    });
    expect(tradePrefill('X', 'USD', null, 'USD').price).toBeNull();
  });
});

describe('sortHoldings', () => {
  const row = (symbol: string, v: number | null, day: number | null, pnl: number | null) =>
    ({ symbol, marketValueBase: v, dayChangePct: day, unrealizedPct: pnl }) as ValuationRow;
  const rows = [row('B', 10, 1, null), row('A', 30, -2, 5), row('C', null, 3, 1)];
  const order = (by: Parameters<typeof sortHoldings>[1]) =>
    sortHoldings(rows, by).map((r) => r.symbol);
  it('sorts by each key, unknown values last', () => {
    expect(order('value')).toEqual(['A', 'B', 'C']);
    expect(order('day')).toEqual(['C', 'B', 'A']);
    expect(order('pnl')).toEqual(['A', 'C', 'B']);
    expect(order('name')).toEqual(['A', 'B', 'C']);
  });
});

describe('closedPositions', () => {
  it('lists fully sold symbols, latest close first, with realized P&L', () => {
    const ledger = computeLedger(
      toTxs([
        tx({ id: '1', symbol: 'AAPL', quantity: 2, price: 10, time: '2025-01-01T00:00:00Z' }),
        tx({
          id: '2',
          symbol: 'AAPL',
          kind: 'sell',
          quantity: 2,
          price: 15,
          time: '2025-02-01T00:00:00Z',
        }),
        tx({ id: '3', symbol: 'MSFT', quantity: 1, price: 10, time: '2025-01-01T00:00:00Z' }),
        tx({
          id: '4',
          symbol: 'MSFT',
          kind: 'sell',
          quantity: 1,
          price: 8,
          time: '2025-03-01T00:00:00Z',
        }),
        tx({ id: '5', symbol: 'NVDA', quantity: 1, price: 10, time: '2025-01-01T00:00:00Z' }),
      ]),
      { costMethod: 'fifo' },
    );
    const closed = closedPositions(ledger);
    expect(closed.map((c) => [c.symbol, c.realized])).toEqual([
      ['MSFT', -2],
      ['AAPL', 10],
    ]);
    expect(closed[0]!.closedAt).toBe('2025-03-01T00:00:00Z');
  });
});

describe('groupByMonth', () => {
  it('groups consecutive rows by local month with net cash per currency', () => {
    const rows = [
      tx({ id: 'a', kind: 'sell', quantity: 1, price: 50, time: '2025-03-20T12:00:00' }),
      tx({ id: 'b', kind: 'buy', quantity: 2, price: 10, fee: 1, time: '2025-03-02T12:00:00' }),
      tx({
        id: 'c',
        kind: 'cashIn',
        amount: 100,
        symbol: null,
        currency: 'EUR',
        time: '2025-01-05T12:00:00',
      }),
    ];
    const g = groupByMonth(rows);
    expect(g.map((m) => m.key)).toEqual(['2025-03', '2025-01']);
    expect(g[0]!.rows.map((r) => r.id)).toEqual(['a', 'b']);
    expect(g[0]!.net).toEqual({ USD: 29 });
    expect(g[1]!.net).toEqual({ EUR: 100 });
  });
});
