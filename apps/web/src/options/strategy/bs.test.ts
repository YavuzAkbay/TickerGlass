import { describe, expect, it } from 'vitest';
import { bsGreeks, bsPrice, normCdf, normPdf } from './bs';

const base = { S: 100, K: 100, T: 1, vol: 0.2, r: 0.05 };

describe('normal distribution', () => {
  it('matches reference values', () => {
    expect(normCdf(0)).toBeCloseTo(0.5, 12);
    expect(normCdf(1.96)).toBeCloseTo(0.9750021048517795, 10);
    expect(normCdf(-1)).toBeCloseTo(0.15865525393145707, 10);
    expect(normCdf(10)).toBeCloseTo(1, 12);
    expect(normCdf(-10)).toBeLessThan(1e-20);
    expect(normPdf(0)).toBeCloseTo(0.3989422804, 9);
  });
});

describe('bsPrice', () => {
  it('matches the textbook reference', () => {
    expect(bsPrice({ ...base, call: true })).toBeCloseTo(10.4506, 3);
    expect(bsPrice({ ...base, call: false })).toBeCloseTo(5.5735, 3);
  });
  it('obeys put-call parity', () => {
    for (const K of [80, 100, 125]) {
      const c = bsPrice({ ...base, K, call: true });
      const p = bsPrice({ ...base, K, call: false });
      expect(c - p).toBeCloseTo(100 - K * Math.exp(-0.05), 8);
    }
  });
  it('handles a zero underlying', () => {
    expect(bsPrice({ ...base, S: 0, call: false })).toBeCloseTo(100 * Math.exp(-0.05), 10);
    expect(bsPrice({ ...base, S: 0, call: true })).toBe(0);
    expect(bsPrice({ ...base, S: 0, T: 0, call: false })).toBe(100);
  });
  it('is intrinsic at T <= 0 or vol <= 0', () => {
    expect(bsPrice({ ...base, T: 0, K: 90, call: true })).toBe(10);
    expect(bsPrice({ ...base, T: -1, K: 90, call: false })).toBe(0);
    expect(bsPrice({ ...base, T: 0, K: 110, call: false })).toBe(10);
    expect(bsPrice({ ...base, vol: 0, K: 95, call: true })).toBe(5);
  });
});

describe('bsGreeks', () => {
  it('matches finite differences', () => {
    for (const call of [true, false]) {
      const g = bsGreeks({ ...base, K: 105, call });
      const f = (o: Partial<typeof base>): number => bsPrice({ ...base, K: 105, ...o, call });
      const h = 1e-3;
      expect(g.delta).toBeCloseTo((f({ S: 100 + h }) - f({ S: 100 - h })) / (2 * h), 6);
      expect(g.gamma).toBeCloseTo((f({ S: 100 + h }) - 2 * f({}) + f({ S: 100 - h })) / (h * h), 5);
      expect(g.vega).toBeCloseTo((f({ vol: 0.2 + h }) - f({ vol: 0.2 - h })) / (2 * h) / 100, 6);
      const dt = 1e-4;
      expect(g.theta).toBeCloseTo((f({ T: 1 - dt }) - f({ T: 1 + dt })) / (2 * dt) / 365, 6);
    }
  });
  it('gives intrinsic greeks when expired', () => {
    expect(bsGreeks({ ...base, T: 0, K: 90, call: true })).toEqual({
      delta: 1,
      gamma: 0,
      theta: 0,
      vega: 0,
    });
    expect(bsGreeks({ ...base, T: 0, K: 110, call: false }).delta).toBe(-1);
    expect(bsGreeks({ ...base, T: 0, K: 110, call: true }).delta).toBe(0);
  });
});
