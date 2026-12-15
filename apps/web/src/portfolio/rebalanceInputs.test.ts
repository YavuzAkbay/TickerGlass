import { describe, expect, it } from 'vitest';
import type { CashRow, ValuationRow } from '@tickerglass/portfolio';
import { UNCLASSIFIED } from './allocation';
import {
  cashInBase,
  cashUnconverted,
  draftFromSaved,
  parseWeights,
  rebalanceHoldings,
  seedWeights,
} from './rebalanceInputs';

const row = (p: Partial<ValuationRow>): ValuationRow =>
  ({
    symbol: 'AAPL',
    currency: 'USD',
    quantity: 10,
    last: 100,
    fxRate: 1,
    marketValueBase: 1000,
    ...p,
  }) as ValuationRow;

describe('rebalanceHoldings', () => {
  it('converts the quote to the base currency with the live FX rate', () => {
    // 100 EUR x 1.1 = 110 USD per share.
    const [h] = rebalanceHoldings(
      [row({ symbol: 'SAP.DE', currency: 'EUR', last: 100, fxRate: 1.1, marketValueBase: 1100 })],
      () => ({ sector: 'Technology', type: 'EQUITY' }),
    );
    expect(h).toMatchObject({ symbol: 'SAP.DE', group: 'Technology', value: 1100 });
    expect(h?.price).toBeCloseTo(110, 9);
    expect(h?.fractional).toBe(false);
  });
  it('marks crypto fractional, unknown sector unclassified, missing FX unpriced', () => {
    const hs = rebalanceHoldings(
      [
        row({ symbol: 'BTC-USD' }),
        row({ symbol: 'ZZZ', fxRate: null, marketValueBase: null }),
        row({ symbol: 'GONE', quantity: 0 }),
      ],
      () => undefined,
    );
    expect(hs.map((h) => h.symbol)).toEqual(['BTC-USD', 'ZZZ']);
    expect(hs[0]?.fractional).toBe(true);
    expect(hs[0]?.group).toBe(UNCLASSIFIED);
    expect(hs[1]).toMatchObject({ price: null, value: null });
  });
});

describe('cashInBase / seedWeights / parseWeights', () => {
  it('sums the base values of cash, ignoring unconverted currencies', () => {
    expect(
      cashInBase([{ valueBase: 100 }, { valueBase: null }, { valueBase: -20 }] as CashRow[]),
    ).toBe(80);
  });
  it('seeds weights rounded down to one decimal', () => {
    const hs = rebalanceHoldings(
      [row({ symbol: 'A', marketValueBase: 600 }), row({ symbol: 'B', marketValueBase: 300 })],
      (s) => ({ sector: s === 'A' ? 'Tech' : 'Tech' }),
    );
    expect(seedWeights(hs, 'holding', 100)).toEqual({ A: 60, B: 30 });
    expect(seedWeights(hs, 'sector', 100)).toEqual({ Tech: 90 });
    const odd = rebalanceHoldings([row({ symbol: 'A', marketValueBase: 100 })], () => undefined);
    expect(seedWeights(odd, 'holding', 200)).toEqual({ A: 33.3 });
    expect(seedWeights([], 'holding', 0)).toEqual({});
  });
  it('parses fields, rejecting blanks and out-of-range numbers', () => {
    expect(parseWeights({ A: '10', B: '2.5' })).toEqual({ A: 10, B: 2.5 });
    expect(parseWeights({ A: '' })).toBeNull();
    expect(parseWeights({ A: '-1' })).toBeNull();
    expect(parseWeights({ A: '101' })).toBeNull();
    expect(parseWeights({ A: 'x' })).toBeNull();
  });
});

describe('cashUnconverted / draftFromSaved', () => {
  it('names the cash currencies without an exchange rate', () => {
    expect(
      cashUnconverted([
        { currency: 'EUR', amount: 5, valueBase: null },
        { currency: 'JPY', amount: 0, valueBase: null },
        { currency: 'GBP', amount: 5, valueBase: 6 },
      ] as CashRow[]),
    ).toEqual(['EUR']);
  });
  it('turns saved targets into the matching draft', () => {
    expect(draftFromSaved(null)).toMatchObject({ level: 'holding', band: '0', stale: false });
    const d = draftFromSaved({ level: 'sector', weights: { Tech: 40.5 }, bandPct: 2 });
    expect(d.rows).toEqual({ holding: {}, sector: { Tech: '40.5' } });
    expect(d.level).toBe('sector');
    expect(d.band).toBe('2');
  });
});
