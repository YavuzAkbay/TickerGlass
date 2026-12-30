import { describe, expect, it } from 'vitest';
import { rebalance, type RebalanceHolding, type RebalanceInput } from './rebalance';

/** value = quantity x price (base currency) unless given. */
function h(
  symbol: string,
  quantity: number,
  price: number,
  extra: Partial<RebalanceHolding> = {},
): RebalanceHolding {
  return {
    symbol,
    group: 'Tech',
    value: quantity * price,
    price,
    quantity,
    fractional: false,
    ...extra,
  };
}

function run(over: Partial<RebalanceInput>) {
  return rebalance({
    level: 'holding',
    weights: {},
    bandPct: 0,
    mode: 'full',
    cash: 0,
    deposit: 0,
    holdings: [],
    fractional: false,
    ...over,
  });
}

const line = (r: ReturnType<typeof run>, key: string) => {
  const l = r.lines.find((x) => x.key === key);
  if (!l) throw new Error(`no line ${key}`);
  return l;
};

describe('rebalance, full mode', () => {
  const holdings = [h('AAPL', 60, 100), h('MSFT', 10, 300)];

  it('sells the overweight, holds the exact, keeps the implied cash', () => {
    const r = run({ weights: { AAPL: 50, MSFT: 30 }, cash: 1000, holdings });
    expect(r.total).toBe(10000);
    expect(r.cashTargetPct).toBe(20);
    expect(r.cashTarget).toBe(2000);
    expect(line(r, 'AAPL').status).toBe('sell');
    expect(line(r, 'AAPL').trades).toEqual([
      { symbol: 'AAPL', side: 'sell', amount: 1000, shares: 10, price: 100 },
    ]);
    expect(line(r, 'MSFT').status).toBe('hold');
    expect(line(r, 'AAPL').currentPct).toBe(60);
    expect(line(r, 'AAPL').driftPct).toBe(10);
    expect(r.cashAfter).toBe(2000);
    expect(r.roundingLeftover).toBeCloseTo(0, 9);
  });

  it('counts a deposit in the total', () => {
    const r = run({ weights: { AAPL: 50, MSFT: 30 }, cash: 1000, deposit: 1000, holdings });
    expect(r.total).toBe(11000);
    expect(line(r, 'AAPL').trades[0]).toMatchObject({ side: 'sell', shares: 5, amount: 500 });
    expect(line(r, 'MSFT').trades[0]).toMatchObject({ side: 'buy', shares: 1, amount: 300 });
    expect(r.cashAfter).toBe(2200);
    expect(r.cashTarget).toBe(2200);
  });

  it('sells a holding without a target entirely', () => {
    const r = run({
      weights: { AAPL: 60 },
      cash: 2000,
      holdings: [h('AAPL', 60, 100), h('XYZ', 40, 50)],
    });
    const x = line(r, 'XYZ');
    expect(x.targeted).toBe(false);
    expect(x.trades).toEqual([
      { symbol: 'XYZ', side: 'sell', amount: 2000, shares: 40, price: 50 },
    ]);
    expect(line(r, 'AAPL').status).toBe('hold');
    expect(r.cashAfter).toBe(4000);
  });

  it('leaves lines inside the band alone', () => {
    const base = { weights: { A: 58 }, cash: 4000, holdings: [h('A', 60, 100)] };
    const inBand = run({ ...base, bandPct: 2.5 });
    expect(line(inBand, 'A').status).toBe('band');
    expect(line(inBand, 'A').planned).toBe(0);
    expect(inBand.trades).toEqual([]);
    const out = run({ ...base, bandPct: 1 });
    expect(line(out, 'A').trades[0]).toMatchObject({ side: 'sell', amount: 200, shares: 2 });
  });

  it('rounds whole shares: buys down, and shows the leftover', () => {
    // total 2000, target 1600, has 900: buy 700 = 2.33 shares of 300.
    const r = run({ weights: { A: 80 }, cash: 1100, holdings: [h('A', 3, 300)] });
    expect(line(r, 'A').trades[0]).toMatchObject({ side: 'buy', shares: 2, amount: 600 });
    expect(r.cashAfter).toBe(500);
    expect(r.roundingLeftover).toBeCloseTo(100, 9);
  });

  it('rounds whole-share sells up, never past the quantity', () => {
    // total 1000, target 500, has 900: sell 400 = 1.33 shares -> 2.
    const r = run({ weights: { A: 50 }, cash: 100, holdings: [h('A', 3, 300)] });
    expect(line(r, 'A').trades[0]).toMatchObject({ side: 'sell', shares: 2, amount: 600 });
    expect(r.cashAfter).toBe(700);
    expect(r.roundingLeftover).toBeCloseTo(200, 9);
    // Selling everything is exact, not rounded past the holding.
    const all = run({ weights: {}, cash: 100, holdings: [h('A', 3, 300)] });
    expect(line(all, 'A').trades[0]).toMatchObject({ shares: 3, amount: 900 });
  });

  it('trades fractions when asked, and always for crypto', () => {
    const frac = run({
      weights: { A: 80 },
      cash: 1100,
      holdings: [h('A', 3, 300)],
      fractional: true,
    });
    expect(line(frac, 'A').trades[0]?.shares).toBeCloseTo(2.333333, 6);
    expect(frac.roundingLeftover).toBeCloseTo(0, 3);
    const crypto = run({
      weights: { 'BTC-USD': 80 },
      cash: 1100,
      holdings: [h('BTC-USD', 3, 300, { fractional: true })],
    });
    expect(line(crypto, 'BTC-USD').trades[0]?.shares).toBeCloseTo(2.333333, 6);
  });

  it('lists a target that is not held with an amount and no share count', () => {
    const r = run({ weights: { NEW: 10 }, cash: 1000, holdings: [h('A', 90, 10)] });
    expect(line(r, 'NEW').trades).toEqual([
      { symbol: 'NEW', side: 'buy', amount: 190, shares: null, price: null },
    ]);
    // The unsized buy is counted as spent: A is sold (900) and NEW takes 190 of the 1900.
    expect(r.unsizedBuys).toBe(190);
    expect(r.cashAfter).toBe(1000 + 900 - 190);
    expect(r.roundingLeftover).toBeCloseTo(0, 9);
    expect(line(r, 'NEW').symbols).toEqual([]);
  });

  it('skips unpriced holdings and trades nothing on an empty portfolio', () => {
    const r = run({
      weights: { A: 100 },
      cash: 1000,
      holdings: [h('A', 5, 100), h('OFF', 5, 1, { value: null, price: null })],
    });
    expect(r.unpriced).toEqual(['OFF']);
    expect(r.positions).toBe(500);
    expect(run({ weights: { A: 100 } }).trades).toEqual([]);
  });
});

describe('rebalance with an unpriced holding', () => {
  const off = (symbol: string, group = 'Tech') =>
    h(symbol, 5, 1, { value: null, price: null, group });

  it('never plans its own line, and sells nothing against the short total', () => {
    const r = run({
      weights: { A: 40, OFF: 30, NEW: 10 },
      cash: 1000,
      holdings: [h('A', 90, 10), off('OFF')],
    });
    expect(line(r, 'OFF')).toMatchObject({ status: 'unpriced', planned: 0, trades: [] });
    // A looks overweight, but only because OFF is missing from the total.
    expect(line(r, 'A')).toMatchObject({ status: 'unpriced', planned: 0, trades: [] });
    // A target that really is not held can still be bought, from the spare cash.
    expect(line(r, 'NEW').trades).toEqual([
      { symbol: 'NEW', side: 'buy', amount: 190, shares: null, price: null },
    ]);
    expect(r.unpriced).toEqual(['OFF']);
  });

  it('keeps buys within the spare cash in full mode', () => {
    // Without the sell of A nothing funds more than the 100 above the cash target.
    const r = run({
      weights: { A: 50, B: 40 },
      cash: 200,
      holdings: [h('A', 80, 10), off('OFF')],
    });
    expect(line(r, 'B').planned).toBe(100);
    expect(r.cashAfter).toBe(100);
    const broke = run({ weights: { B: 100 }, holdings: [h('A', 80, 10), off('OFF')] });
    expect(line(broke, 'B')).toMatchObject({ status: 'unpriced', planned: 0 });
  });

  it('leaves a sector that contains one untraded', () => {
    const r = run({
      level: 'sector',
      weights: { Tech: 80, Health: 10, Energy: 10 },
      cash: 1000,
      holdings: [h('A', 10, 10), off('OFF'), off('OIL', 'Energy')],
    });
    for (const key of ['Tech', 'Energy'])
      expect(line(r, key)).toMatchObject({ status: 'unpriced', planned: 0, trades: [] });
    expect(line(r, 'Health').status).toBe('nothing');
    expect(r.trades).toEqual([]);
  });
});

describe('rebalance, new cash only', () => {
  const holdings = [h('A', 50, 100), h('B', 60, 50), h('C', 100, 10)];
  const weights = { A: 40, B: 30, C: 20 };

  it('spreads the investable cash over the shortfalls and never sells', () => {
    // total 11000, cash target 1100, investable 900. A (5000 vs 4400) is over: held.
    // Shortfalls B 300, C 1200 -> x0.6: B 180 (3 shares, 150), C 720 (72 shares).
    const r = run({ mode: 'cash', weights, cash: 1000, deposit: 1000, holdings });
    expect(r.investable).toBe(900);
    expect(line(r, 'A').status).toBe('hold');
    expect(line(r, 'B').trades[0]).toMatchObject({ side: 'buy', shares: 3, amount: 150 });
    expect(line(r, 'C').trades[0]).toMatchObject({ side: 'buy', shares: 72, amount: 720 });
    expect(r.trades.every((t) => t.side === 'buy')).toBe(true);
    expect(r.cashAfter).toBe(1130);
  });

  it('does nothing when the cash does not exceed the cash target', () => {
    const r = run({
      mode: 'cash',
      weights: { A: 30, B: 30, C: 20 },
      cash: 1000,
      deposit: 1000,
      holdings,
    });
    expect(r.investable).toBe(0);
    expect(r.trades).toEqual([]);
    expect(r.lines.every((l) => l.status === 'hold')).toBe(true);
  });

  it('negative cash gives no trades', () => {
    const r = run({ mode: 'cash', weights, cash: -500, holdings });
    expect(r.investable).toBe(0);
    expect(r.trades).toEqual([]);
  });

  it('excludes lines inside the band from the shortfall', () => {
    // B is 2.7 points under: in a 5-point band. C alone gets the 900.
    const r = run({ mode: 'cash', weights, cash: 1000, deposit: 1000, holdings, bandPct: 5 });
    expect(line(r, 'B').status).toBe('band');
    expect(line(r, 'C').trades[0]).toMatchObject({ shares: 90, amount: 900 });
  });
});

describe('rebalance, sector level', () => {
  const holdings = [
    h('A', 40, 100, { group: 'Tech' }),
    h('B', 40, 50, { group: 'Tech' }),
    h('C', 100, 20, { group: 'Health' }),
  ];
  const weights = { Tech: 50, Health: 30, Energy: 10 };

  it('splits a sector delta over its holdings by current weight', () => {
    // total 10000. Tech 6000 -> 5000: sell 1000 split 2/3 : 1/3 = 666.67 / 333.33
    // = 6.67 / 6.67 shares -> 7 each (rounded up). Health 2000 -> 3000: buy 1000 = 50 shares.
    const r = run({ level: 'sector', weights, cash: 2000, holdings });
    expect(line(r, 'Tech').trades).toEqual([
      { symbol: 'A', side: 'sell', amount: 700, shares: 7, price: 100 },
      { symbol: 'B', side: 'sell', amount: 350, shares: 7, price: 50 },
    ]);
    expect(line(r, 'Health').trades).toEqual([
      { symbol: 'C', side: 'buy', amount: 1000, shares: 50, price: 20 },
    ]);
    expect(r.cashAfter).toBe(2050);
  });

  it('reports a sector with no holding as nothing to buy', () => {
    const r = run({ level: 'sector', weights, cash: 2000, holdings });
    const e = line(r, 'Energy');
    expect(e.status).toBe('nothing');
    expect(e.trades).toEqual([]);
    expect(e.symbols).toEqual([]);
  });

  it('cash-only skips the empty sector and gives the cash to the others', () => {
    const r = run({ level: 'sector', mode: 'cash', weights, cash: 2000, holdings });
    expect(r.investable).toBe(1000);
    expect(line(r, 'Energy').status).toBe('nothing');
    expect(line(r, 'Health').trades).toEqual([
      { symbol: 'C', side: 'buy', amount: 1000, shares: 50, price: 20 },
    ]);
    expect(line(r, 'Tech').trades).toEqual([]);
  });
});
