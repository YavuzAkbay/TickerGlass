import { rebalance, type RebalanceHolding } from '@tickerglass/portfolio';
import { describe, expect, it } from 'vitest';
import { holdingPlans } from './targets';

const holding = (symbol: string, value: number, price: number): RebalanceHolding => ({
  symbol,
  group: 'Tech',
  value,
  price,
  quantity: value / price,
  fractional: false,
});

const plan = (mode: 'full' | 'cash', level: 'holding' | 'sector' = 'holding', bandPct = 0) =>
  rebalance({
    level,
    weights: level === 'holding' ? { A: 30, B: 50, C: 20 } : { Tech: 50 },
    bandPct,
    mode,
    cash: 0,
    deposit: 0,
    holdings: [holding('A', 500, 10), holding('B', 300, 10), holding('C', 200, 10)],
    fractional: false,
  });

describe('holdingPlans', () => {
  it('gives each holding its weight, target and trade', () => {
    const p = holdingPlans(plan('full'), 'holding', 'full');
    expect(p.get('A')).toMatchObject({
      weight: 50,
      target: 30,
      trade: { side: 'sell', shares: 20 },
    });
    expect(p.get('B')).toMatchObject({
      weight: 30,
      target: 50,
      trade: { side: 'buy', shares: 20 },
    });
    expect(p.get('C')).toMatchObject({ trade: null, note: 'onTarget' });
  });

  it('says why there is no trade', () => {
    expect(holdingPlans(plan('cash'), 'holding', 'cash').get('A')?.note).toBe('noSells');
    expect(holdingPlans(plan('full', 'holding', 25), 'holding', 'full').get('B')?.note).toBe(
      'inBand',
    );
  });

  it('says when a missing price keeps a holding out of the plan', () => {
    const result = rebalance({
      level: 'holding',
      weights: { A: 50 },
      bandPct: 0,
      mode: 'full',
      cash: 0,
      deposit: 0,
      holdings: [holding('A', 500, 10), { ...holding('B', 300, 10), value: null }],
      fractional: false,
    });
    expect(holdingPlans(result, 'holding', 'full').get('A')).toMatchObject({
      trade: null,
      note: 'unpriced',
    });
  });

  it('has trades but no per-holding target with sector targets', () => {
    const p = holdingPlans(plan('full', 'sector'), 'sector', 'full');
    expect(p.get('A')).toMatchObject({ weight: null, target: null, trade: { side: 'sell' } });
  });
});
