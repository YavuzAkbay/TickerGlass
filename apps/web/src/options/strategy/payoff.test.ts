import { describe, expect, it } from 'vitest';
import {
  curve,
  expiryAnalysis,
  expirySec,
  firstExpiry,
  legCost,
  legValueAt,
  netCost,
  netGreeks,
  priceRange,
  probProfit,
  strategyPnl,
} from './payoff';
import { bsGreeks, bsPrice } from './bs';
import type { Leg, PricingEnv, Strategy } from './types';

const EXP = '2026-02-20';
const FAR = '2026-03-20';
const env: PricingEnv = { spot: 100, rate: 0.04, now: Date.UTC(2026, 0, 2) / 1000 };

let n = 0;
const leg = (
  kind: Leg['kind'],
  qty: number,
  strike: number | undefined,
  premium: number,
  expiry: string | undefined = EXP,
  iv = 0.25,
): Leg =>
  kind === 'stock'
    ? { id: `l${n++}`, kind, qty, premium }
    : { id: `l${n++}`, kind, qty, strike: strike as number, expiry, premium, iv };
const strat = (legs: Leg[], multiplier = 100): Strategy => ({
  id: 's',
  name: 's',
  symbol: 'X',
  legs,
  multiplier,
  createdAt: 0,
  updatedAt: 0,
});
const analyse = (legs: Leg[]) => expiryAnalysis(strat(legs), env);

describe('expirySec', () => {
  it('is 16:00 New York with DST', () => {
    expect(expirySec('2026-01-16')).toBe(Date.UTC(2026, 0, 16, 21, 0, 0) / 1000);
    expect(expirySec('2026-07-17')).toBe(Date.UTC(2026, 6, 17, 20, 0, 0) / 1000);
    expect(expirySec('2026-03-06')).toBe(Date.UTC(2026, 2, 6, 21, 0, 0) / 1000);
    expect(expirySec('2026-03-09')).toBe(Date.UTC(2026, 2, 9, 20, 0, 0) / 1000);
    expect(expirySec('nope')).toBeNaN();
  });
});

describe('leg values', () => {
  it('computes cost, intrinsic at expiry and BS before', () => {
    const c = leg('call', 2, 100, 3);
    expect(legCost(c, 100)).toBe(600);
    expect(legCost(leg('stock', 10, undefined, 50), 100)).toBe(500);
    const at = expirySec(EXP);
    expect(legValueAt(c, 110, at, env, 100)).toBe(2000);
    expect(legValueAt(c, 90, at, env, 100)).toBe(0);
    const T = (at - env.now) / (365 * 86400);
    expect(legValueAt(c, 100, env.now, env, 100)).toBeCloseTo(
      2 * 100 * bsPrice({ S: 100, K: 100, T, vol: 0.25, r: 0.04, call: true }),
      8,
    );
    expect(legValueAt(leg('stock', -5, undefined, 0), 20, 0, env, 100)).toBe(-100);
  });
  it('strategyPnl and curve', () => {
    const s = strat([leg('call', 1, 100, 5)]);
    const at = expirySec(EXP);
    expect(strategyPnl(s, 120, at, env)).toBe(1500);
    const c = curve(s, env, at, [80, 120], 5);
    expect(c.map((p) => p.x)).toEqual([80, 90, 100, 110, 120]);
    expect(c[0]!.y).toBe(-500);
    expect(c[4]!.y).toBe(1500);
    expect(curve(s, env, at, [80, 120])).toHaveLength(241);
  });
  it('netCost, firstExpiry', () => {
    const s = strat([leg('call', 1, 100, 5), leg('put', -1, 90, 2, FAR)]);
    expect(netCost(s)).toBe(300);
    expect(firstExpiry(s)).toBe(EXP);
    expect(firstExpiry(strat([leg('stock', 1, undefined, 10)]))).toBeNull();
  });
});

describe('expiryAnalysis single expiry', () => {
  it('long call', () => {
    const a = analyse([leg('call', 1, 100, 5)]);
    expect(a).toEqual({ maxProfit: 'unlimited', maxLoss: 500, breakevens: [105], approx: false });
  });
  it('long put', () => {
    const a = analyse([leg('put', 1, 100, 4)]);
    expect(a.maxProfit).toBeCloseTo(9600);
    expect(a.maxLoss).toBe(400);
    expect(a.breakevens).toEqual([96]);
  });
  it('short call has unlimited loss', () => {
    const a = analyse([leg('call', -1, 100, 5)]);
    expect(a).toMatchObject({ maxProfit: 500, maxLoss: 'unlimited' });
    expect(a.breakevens).toEqual([105]);
  });
  it('covered call', () => {
    const a = analyse([leg('stock', 100, undefined, 100), leg('call', -1, 105, 2)]);
    expect(a.maxProfit).toBeCloseTo(700);
    expect(a.maxLoss).toBeCloseTo(9800);
    expect(a.breakevens[0]).toBeCloseTo(98);
  });
  it('protective put', () => {
    const a = analyse([leg('stock', 100, undefined, 100), leg('put', 1, 95, 2)]);
    expect(a.maxProfit).toBe('unlimited');
    expect(a.maxLoss).toBeCloseTo(700);
    expect(a.breakevens[0]).toBeCloseTo(102);
  });
  it('bull call spread', () => {
    const a = analyse([leg('call', 1, 100, 5), leg('call', -1, 110, 2)]);
    expect(a.maxProfit).toBeCloseTo(700);
    expect(a.maxLoss).toBeCloseTo(300);
    expect(a.breakevens).toEqual([103]);
  });
  it('bear put spread', () => {
    const a = analyse([leg('put', 1, 100, 5), leg('put', -1, 90, 2)]);
    expect(a.maxProfit).toBeCloseTo(700);
    expect(a.maxLoss).toBeCloseTo(300);
    expect(a.breakevens[0]).toBeCloseTo(97);
  });
  it('bull put (credit) spread', () => {
    const a = analyse([leg('put', -1, 100, 5), leg('put', 1, 90, 2)]);
    expect(a.maxProfit).toBeCloseTo(300);
    expect(a.maxLoss).toBeCloseTo(700);
    expect(a.breakevens[0]).toBeCloseTo(97);
  });
  it('bear call (credit) spread', () => {
    const a = analyse([leg('call', -1, 100, 5), leg('call', 1, 110, 2)]);
    expect(a.maxProfit).toBeCloseTo(300);
    expect(a.maxLoss).toBeCloseTo(700);
    expect(a.breakevens[0]).toBeCloseTo(103);
  });
  it('long straddle', () => {
    const a = analyse([leg('call', 1, 100, 4), leg('put', 1, 100, 3)]);
    expect(a.maxProfit).toBe('unlimited');
    expect(a.maxLoss).toBeCloseTo(700);
    expect(a.breakevens[0]).toBeCloseTo(93);
    expect(a.breakevens[1]).toBeCloseTo(107);
  });
  it('long strangle and short strangle', () => {
    const legs = [leg('call', 1, 105, 2), leg('put', 1, 95, 2)];
    const l = analyse(legs);
    expect(l.maxLoss).toBeCloseTo(400);
    expect(l.breakevens[0]).toBeCloseTo(91);
    expect(l.breakevens[1]).toBeCloseTo(109);
    const s = analyse(legs.map((x) => ({ ...x, qty: -x.qty })));
    expect(s.maxProfit).toBeCloseTo(400);
    expect(s.maxLoss).toBe('unlimited');
    expect(s.breakevens[0]).toBeCloseTo(91);
  });
  it('iron condor', () => {
    const a = analyse([
      leg('put', 1, 90, 1),
      leg('put', -1, 95, 2.5),
      leg('call', -1, 105, 2.5),
      leg('call', 1, 110, 1),
    ]);
    expect(a.maxProfit).toBeCloseTo(300);
    expect(a.maxLoss).toBeCloseTo(200);
    expect(a.breakevens[0]).toBeCloseTo(92);
    expect(a.breakevens[1]).toBeCloseTo(108);
  });
  it('iron butterfly', () => {
    const a = analyse([
      leg('put', 1, 90, 1),
      leg('put', -1, 100, 4),
      leg('call', -1, 100, 4),
      leg('call', 1, 110, 1),
    ]);
    expect(a.maxProfit).toBeCloseTo(600);
    expect(a.maxLoss).toBeCloseTo(400);
    expect(a.breakevens[0]).toBeCloseTo(94);
    expect(a.breakevens[1]).toBeCloseTo(106);
  });
  it('long call butterfly', () => {
    const a = analyse([leg('call', 1, 90, 11), leg('call', -2, 100, 5), leg('call', 1, 110, 2)]);
    // cost 11 - 10 + 2 = 3 per share.
    expect(a.maxProfit).toBeCloseTo(700);
    expect(a.maxLoss).toBeCloseTo(300);
    expect(a.breakevens[0]).toBeCloseTo(93);
    expect(a.breakevens[1]).toBeCloseTo(107);
  });
  it('stock only is linear at now', () => {
    const a = analyse([leg('stock', 10, undefined, 50)]);
    expect(a).toEqual({ maxProfit: 'unlimited', maxLoss: 500, breakevens: [50], approx: false });
    expect(analyse([leg('stock', -10, undefined, 50)])).toMatchObject({
      maxProfit: 500,
      maxLoss: 'unlimited',
    });
  });
  it('empty strategy', () => {
    expect(analyse([])).toEqual({ maxProfit: 0, maxLoss: 0, breakevens: [], approx: false });
  });
  it('a zero-valued flat tail reports where it starts', () => {
    const a = analyse([leg('put', 1, 90, 0), leg('put', -1, 80, 0)]);
    expect(a.maxProfit).toBeCloseTo(1000);
    expect(a.maxLoss).toBeCloseTo(0);
    expect(a.breakevens).toEqual([90]);
  });
  it('ignores floating noise in the end slope', () => {
    const a = analyse([
      leg('call', 0.1, 100, 1),
      leg('call', 0.2, 100, 1),
      leg('call', -0.3, 100, 2),
    ]);
    expect(a.maxProfit).not.toBe('unlimited');
  });
});

describe('expiryAnalysis multi expiry', () => {
  it('is approximate and flagged', () => {
    const a = analyse([leg('call', -1, 100, 3, EXP), leg('call', 1, 100, 5, FAR)]);
    expect(a.approx).toBe(true);
    expect(typeof a.maxProfit).toBe('number');
    expect(typeof a.maxLoss).toBe('number'); // far call delta offsets the short near call
    expect(a.breakevens.length).toBeGreaterThanOrEqual(1);
  });
});

describe('fixes', () => {
  it('clamps max profit and loss at zero', () => {
    const a = analyse([leg('put', -1, 100, 14), leg('put', 1, 90, 1)]);
    expect(a.maxLoss).toBe(0);
    expect(a.maxProfit).toBeCloseTo(1300);
    const b = analyse([leg('call', 1, 100, 0), leg('call', 1, 110, 0)]);
    expect(b.maxLoss).toBe(0);
  });
  it('collapses zero runs and caps numeric breakevens', () => {
    const a = analyse([leg('put', 1, 90, 3, '2026-06-18'), leg('put', -1, 100, 3, '2026-03-20')]);
    expect(a.approx).toBe(true);
    expect(a.breakevens.length).toBeLessThanOrEqual(8);
    const b = analyse([leg('call', -1, 100, 3, EXP), leg('call', 1, 100, 3, FAR)]);
    expect(b.breakevens.length).toBeLessThanOrEqual(8);
  });
  it('memoises expirySec', () => {
    expect(expirySec('2026-02-20')).toBe(expirySec('2026-02-20'));
  });
});

describe('netGreeks', () => {
  it('sums legs times qty and multiplier; stock delta is qty', () => {
    const c = leg('call', 2, 100, 3);
    const g = netGreeks(strat([c, leg('stock', 50, undefined, 100)]), env);
    const T = (expirySec(EXP) - env.now) / (365 * 86400);
    const one = bsGreeks({ S: 100, K: 100, T, vol: 0.25, r: 0.04, call: true });
    expect(g.delta).toBeCloseTo(one.delta * 200 + 50, 8);
    expect(g.gamma).toBeCloseTo(one.gamma * 200, 8);
    expect(g.theta).toBeCloseTo(one.theta * 200, 8);
    expect(g.vega).toBeCloseTo(one.vega * 200, 8);
    expect(g.theta).toBeLessThan(0);
  });
});

describe('probProfit', () => {
  it('long ATM call is below one half, short far OTM put above 0.8', () => {
    const lc = probProfit(strat([leg('call', 1, 100, 4)]), env, 0.25)!;
    expect(lc).toBeGreaterThan(0.3);
    expect(lc).toBeLessThan(0.5);
    const sp = probProfit(strat([leg('put', -1, 70, 0.3)]), env, 0.25)!;
    expect(sp).toBeGreaterThan(0.8);
  });
  it('is null without options or vol', () => {
    expect(probProfit(strat([leg('stock', 1, undefined, 10)]), env, 0.25)).toBeNull();
    expect(probProfit(strat([leg('call', 1, 100, 4)]), env, 0)).toBeNull();
  });
});

describe('priceRange', () => {
  it('covers strikes and expected move, lo >= 0', () => {
    const s = strat([leg('call', 1, 150, 1), leg('put', 1, 50, 1)]);
    const [lo, hi] = priceRange(s, env);
    expect(lo).toBeLessThanOrEqual(50 - 0.15 * 100 + 1e-9);
    expect(hi).toBeGreaterThanOrEqual(150 + 15 - 1e-9);
    const [l2, h2] = priceRange(strat([leg('call', 1, 100, 1)]), env, 20);
    expect(l2).toBe(40);
    expect(h2).toBe(160);
    expect(priceRange(strat([leg('call', 1, 100, 1)]), { ...env, spot: 1 }, 10)[0]).toBe(0);
  });
});
