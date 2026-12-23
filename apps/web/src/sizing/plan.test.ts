import { describe, expect, it } from 'vitest';
import { buildPlan, planFromPosition, roundPrice, type PositionDrawingLike } from './plan';

const drawing = (
  type: string,
  prices: [number, number, number],
  style = {},
): PositionDrawingLike => ({
  type,
  points: [
    { time: 100, price: prices[0] },
    { time: 300, price: prices[1] },
    { time: 200, price: prices[2] },
  ],
  style: {
    accountSize: 10000,
    risk: 1,
    riskUnit: 'percent',
    lotSize: 1,
    wholeUnits: true,
    ...style,
  },
});

describe('planFromPosition', () => {
  it('reads a long: points 0/1/2 are entry/target/stop, size from the drawing risk', () => {
    const p = planFromPosition(drawing('long-position', [100, 110, 95]));
    expect(p).toMatchObject({
      side: 'long',
      entry: 100,
      target: 110,
      stop: 95,
      from: 100,
      to: 300,
    });
    expect(p?.quantity).toBe(20); // 100 at risk / 5 per unit
  });
  it('reads a short and multiplies lots by the lot size', () => {
    const p = planFromPosition(drawing('short-position', [100, 90, 105], { lotSize: 10, risk: 5 }));
    expect(p?.side).toBe('short');
    expect(p?.quantity).toBe(100); // 500 / (5 * 10) = 10 lots of 10
  });
  it('has no quantity when the risk budget buys nothing', () => {
    expect(
      planFromPosition(drawing('long-position', [100, 110, 95], { risk: 0 }))?.quantity,
    ).toBeNull();
  });
  it('rejects other drawings and bad prices', () => {
    expect(planFromPosition(drawing('trend-line', [100, 110, 95]))).toBeNull();
    expect(planFromPosition(drawing('long-position', [100, 110, Number.NaN]))).toBeNull();
    expect(planFromPosition({ ...drawing('long-position', [1, 2, 0.5]), points: [] })).toBeNull();
  });
});

describe('price rounding', () => {
  it('rounds to the symbol decimals, else 7 significant digits', () => {
    expect(roundPrice(1.1049572054321, 4)).toBe(1.105);
    expect(roundPrice(1.1049572054321, null)).toBe(1.104957);
    expect(roundPrice(187.123456789, 0)).toBe(187);
  });
  it('rounds the plan prices and sizes from the rounded values', () => {
    const p = planFromPosition(drawing('long-position', [100.004, 110.0049, 95.0051]), 2);
    expect(p).toMatchObject({ entry: 100, target: 110, stop: 95.01 });
    expect(p?.quantity).toBe(Math.floor(100 / 4.99));
  });
});

const input = {
  side: 'long' as const,
  entry: 100,
  stop: 95,
  target: 110 as number | null,
  quantity: 20 as number | null,
  symbol: ' aapl ',
  setup: ' Breakout ',
  tags: ['a'],
  noteId: null,
};

describe('buildPlan', () => {
  it('builds a planned body', () => {
    const r = buildPlan(input);
    expect(r).toEqual({
      ok: true,
      value: {
        transactionId: null,
        symbol: 'AAPL',
        noteId: null,
        setup: 'Breakout',
        tags: ['a'],
        stop: 95,
        rMultiple: null,
        status: 'planned',
        side: 'long',
        entry: 100,
        target: 110,
        quantity: 20,
      },
    });
  });
  it('allows no target and no quantity', () => {
    const r = buildPlan({ ...input, target: null, quantity: null });
    expect(r.ok && r.value.target).toBeNull();
  });
  it('checks the sides of stop and target', () => {
    expect(buildPlan({ ...input, stop: 101 }).ok).toBe(false);
    expect(buildPlan({ ...input, target: 99 }).ok).toBe(false);
    expect(buildPlan({ ...input, side: 'short', stop: 105, target: 90 }).ok).toBe(true);
    expect(buildPlan({ ...input, side: 'short', stop: 95 }).ok).toBe(false);
  });
  it('requires a symbol and positive numbers', () => {
    expect(buildPlan({ ...input, symbol: ' ' }).ok).toBe(false);
    expect(buildPlan({ ...input, entry: Number.NaN }).ok).toBe(false);
    expect(buildPlan({ ...input, quantity: 0 }).ok).toBe(false);
  });
});
