import { describe, expect, it } from 'vitest';
import { parseQuickTrade, type QuickContext, type QuickResult } from './quickTrade';

const now = new Date(2026, 11, 11, 15, 30);

const ctx: QuickContext = {
  baseCurrency: 'USD',
  now,
  quote: (s) =>
    ({
      AAPL: { last: 182.5, currency: 'USD' },
      VOD: { last: 7250, currency: 'GBp' },
      SAP: { last: 210, currency: 'EUR' },
    })[s],
  position: (s) =>
    ({ NVDA: { quantity: 60, currency: 'USD' }, SAP: { quantity: 5, currency: 'EUR' } })[s],
};

const ok = (r: QuickResult) => {
  if (r.state !== 'ok') throw new Error(`expected ok, got ${JSON.stringify(r)}`);
  return r;
};
const hint = (r: QuickResult) => (r.state === 'invalid' ? r.hint : `<${r.state}>`);

describe('parseQuickTrade', () => {
  it('is empty for blank input', () => {
    expect(parseQuickTrade('   ', ctx).state).toBe('empty');
  });

  it('parses a full buy with fee', () => {
    const r = ok(parseQuickTrade('buy 10 aapl @ 180 fee 1', ctx));
    expect(r.form).toMatchObject({
      kind: 'buy',
      symbol: 'AAPL',
      quantity: '10',
      price: '180',
      fee: '1',
      currency: 'USD',
      time: '2026-12-11T15:30',
    });
    expect(r.livePrice).toBe(false);
    expect(r.summary).toContain('Buy 10 AAPL');
  });

  it('takes the symbol anywhere and accepts aliases and $ prices', () => {
    const r = ok(parseQuickTrade('b aapl 3 $181.25', ctx));
    expect(r.form).toMatchObject({ kind: 'buy', quantity: '3', price: '181.25' });
  });

  it('fills the live price when none is typed', () => {
    const r = ok(parseQuickTrade('buy 2 aapl', ctx));
    expect(r.form.price).toBe('182.5');
    expect(r.livePrice).toBe(true);
  });

  it('converts a sub-unit quote to the major currency', () => {
    const r = ok(parseQuickTrade('buy 100 vod', ctx));
    expect(r.form).toMatchObject({ currency: 'GBP', price: '72.5' });
  });

  it('does not use a live price quoted in another currency', () => {
    expect(hint(parseQuickTrade('buy 2 aapl eur', ctx))).toMatch(/price/i);
  });

  it('asks for a price when no quote is known', () => {
    expect(hint(parseQuickTrade('buy 5 zzz', ctx))).toBe('Price needed: no live quote for ZZZ yet');
  });

  it('sells all of a holding in its currency', () => {
    const r = ok(parseQuickTrade('sell all sap', ctx));
    expect(r.form).toMatchObject({ kind: 'sell', quantity: '5', currency: 'EUR', price: '210' });
  });

  it('rejects sell all without a position', () => {
    expect(hint(parseQuickTrade('sell all aapl', ctx))).toBe('No open AAPL position');
  });

  it('parses dividends with withholding tax', () => {
    const r = ok(parseQuickTrade('div aapl 12.40 tax 1.8', ctx));
    expect(r.form).toMatchObject({ kind: 'dividend', amount: '12.4', fee: '1.8' });
  });

  it('parses cash rows with a currency and no symbol', () => {
    const r = ok(parseQuickTrade('deposit 5,000 eur', ctx));
    expect(r.form).toMatchObject({ kind: 'cashIn', amount: '5000', currency: 'EUR', symbol: '' });
    expect(hint(parseQuickTrade('deposit 100 aapl', ctx))).toBe('Deposit takes no symbol');
  });

  it('parses splits as a number or a ratio', () => {
    expect(ok(parseQuickTrade('split nvda 10', ctx)).form.quantity).toBe('10');
    expect(ok(parseQuickTrade('split nvda 1:10', ctx)).form.quantity).toBe('0.1');
  });

  it('reads dates', () => {
    expect(ok(parseQuickTrade('buy 1 aapl 180 yesterday', ctx)).form.time).toBe('2026-12-10T15:30');
    expect(ok(parseQuickTrade('buy 1 aapl 180 2026-03-02', ctx)).form.time).toBe(
      '2026-03-02T15:30',
    );
  });

  it('explains what is wrong', () => {
    expect(hint(parseQuickTrade('hold 10 aapl', ctx))).toMatch(/^Start with/);
    expect(hint(parseQuickTrade('buy 10 aapl msft', ctx))).toBe('Unexpected "msft"');
    expect(hint(parseQuickTrade('buy 1 aapl 2 3', ctx))).toBe('Too many numbers for buy');
    expect(hint(parseQuickTrade('buy aapl', ctx))).toBe('Quantity: required');
    expect(hint(parseQuickTrade('buy 1,2,3 aapl', ctx))).toBe('"1,2,3" is not a number');
    expect(hint(parseQuickTrade('div aapl 5 tax 9', ctx))).toBe(
      'Fee: cannot exceed the gross amount',
    );
  });
});
