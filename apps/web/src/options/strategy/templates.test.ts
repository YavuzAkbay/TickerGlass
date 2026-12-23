import { describe, expect, it } from 'vitest';
import type { OptionContract, OptionsResponse } from '../api';
import { buildTemplate, TEMPLATES } from './templates';
import { expiryAnalysis } from './payoff';
import type { Strategy } from './types';

const STRIKES = [80, 85, 90, 95, 100, 105, 110, 115, 120];
const contract = (strike: number, over: Partial<OptionContract> = {}): OptionContract => ({
  contract: `C${strike}`,
  strike,
  last: null,
  bid: 1,
  ask: 3,
  change: null,
  volume: null,
  openInterest: null,
  iv: 0.3,
  itm: false,
  ...over,
});
const chain = (expiry: string, over: Partial<OptionsResponse> = {}): OptionsResponse => ({
  symbol: 'X',
  currency: 'USD',
  spot: 101,
  expiries: [expiry],
  expiry,
  calls: STRIKES.map((k) => contract(k)),
  puts: STRIKES.map((k) => contract(k)),
  summary: {
    daysToExpiry: 30,
    atmStrike: 100,
    atmIv: 0.3,
    expectedMove: null,
    expectedMovePct: null,
    upper: null,
    lower: null,
    straddle: null,
    putCallVolume: null,
    putCallOi: null,
  },
  ...over,
});
const ids = () => {
  let i = 0;
  return () => `id${i++}`;
};
const build = (
  id: string,
  c = chain('2099-01-15'),
  width = 1,
  far: OptionsResponse | null = null,
) => buildTemplate(id, c, { qty: 1, width, farChain: far, newId: ids() });

describe('buildTemplate', () => {
  it('every template except the calendar builds legs', () => {
    for (const t of TEMPLATES) {
      const legs = build(t.id);
      if (t.needsFarChain) expect(legs).toEqual([]);
      else expect(legs.length).toBeGreaterThan(0);
    }
  });
  it('picks strikes around the nearest-to-spot ATM', () => {
    const legs = build('iron_condor', chain('2099-01-15'), 1);
    expect(legs.map((l) => [l.kind, l.qty, l.strike])).toEqual([
      ['put', 1, 90],
      ['put', -1, 95],
      ['call', -1, 105],
      ['call', 1, 110],
    ]);
    expect(build('bull_call_spread', chain('2099-01-15'), 2).map((l) => l.strike)).toEqual([
      100, 110,
    ]);
    expect(build('long_call')[0]!.expiry).toBe('2099-01-15');
  });
  it('clamps strikes at the chain edge', () => {
    expect(build('long_strangle', chain('2099-01-15'), 50)).toEqual([]);
    const edge = chain('2099-01-15', { spot: 119 });
    expect(build('iron_condor', edge).map((l) => l.strike)).toEqual([100, 105, 115, 120]);
    const low = chain('2099-01-15', { spot: 80 });
    expect(build('long_call_butterfly', low).map((l) => l.strike)).toEqual([80, 85, 90]);
    expect(build('iron_condor', low).map((l) => l.strike)).toEqual([80, 85, 95, 100]);
    const small = chain('2099-01-15', { calls: STRIKES.slice(0, 3).map((k) => contract(k)) });
    expect(build('iron_condor', small)).toEqual([]);
  });
  it('premium falls back mid, last, bs from iv, 0', () => {
    const c = chain('2099-01-15', {
      calls: [
        contract(100, { bid: 2, ask: 4 }),
        contract(105, { bid: 0, ask: 4, last: 1.7 }),
        contract(110, { bid: null, ask: null, last: null, iv: 0.3 }),
        contract(115, { bid: null, ask: null, last: null, iv: null }),
      ],
      puts: [],
    });
    const p = (k: number): number => {
      const legs = buildTemplate('long_call', { ...c, spot: k }, { qty: 1, width: 1 });
      return legs[0]!.premium;
    };
    expect(p(100)).toBe(3);
    expect(p(105)).toBe(1.7);
    expect(p(110)).toBeGreaterThan(5);
    expect(p(115)).toBeGreaterThan(0); // nearest strike's iv on that side
    const bare = chain('2099-01-15', {
      calls: [contract(100, { bid: null, ask: null, last: null, iv: null })],
      puts: [],
    });
    expect(buildTemplate('long_call', bare, { qty: 1, width: 1 })[0]!.premium).toBe(0);
    expect(buildTemplate('long_call', { ...c, spot: 110 }, { qty: 1, width: 1 })[0]!.iv).toBe(0.3);
  });
  it('picks strikes from the sides a template uses', () => {
    const c = chain('2099-01-15', {
      calls: [95, 100, 105, 110].map((k) => contract(k)),
      puts: [90, 95, 100, 105].map((k) => contract(k)),
      spot: 100,
    });
    expect(build('long_call', c, 1, null)[0]!.strike).toBe(100);
    expect(build('long_straddle', c).map((l) => l.strike)).toEqual([100, 100]);
    expect(build('iron_condor', c)).toEqual([]); // intersection 95..105 is too short
    const one = chain('2099-01-15', {
      calls: [contract(100), contract(105)],
      puts: [contract(95), contract(100)],
      spot: 100,
    });
    expect(build('long_put', one)[0]!.strike).toBe(100);
    const stockLegs = build('covered_call', chain('2099-01-15'));
    expect(stockLegs[0]).toMatchObject({ kind: 'stock', qty: 100 });
    expect(
      buildTemplate('covered_call', chain('2099-01-15'), { qty: 2, width: 1, multiplier: 10 })[0]!
        .qty,
    ).toBe(20);
  });
  it('calendar needs the far chain', () => {
    expect(build('calendar_call_spread')).toEqual([]);
    const far = chain('2099-02-15');
    const legs = build('calendar_call_spread', chain('2099-01-15'), 1, far);
    expect(legs.map((l) => [l.qty, l.strike, l.expiry])).toEqual([
      [-1, 100, '2099-01-15'],
      [1, 100, '2099-02-15'],
    ]);
  });
  it('returns nothing without strikes or an expiry', () => {
    expect(build('long_call', chain('2099-01-15', { calls: [], puts: [] }))).toEqual([]);
    expect(build('long_call', chain('2099-01-15', { expiry: null }))).toEqual([]);
  });
  it('built iron condor analyses as defined risk', () => {
    const s: Strategy = {
      id: 's',
      name: 's',
      symbol: 'X',
      multiplier: 100,
      createdAt: 0,
      updatedAt: 0,
      legs: build('iron_condor'),
    };
    const a = expiryAnalysis(s, { spot: 101, rate: 0.04, now: Date.UTC(2098, 11, 1) / 1000 });
    expect(a.maxProfit).not.toBe('unlimited');
    expect(a.maxLoss).not.toBe('unlimited');
  });
});
