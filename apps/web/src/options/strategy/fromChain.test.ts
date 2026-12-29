import { beforeEach, describe, expect, it } from 'vitest';
import type { OptionContract } from '../api';
import { addPick, legFromCell, quoteOf } from './fromChain';
import { MAX_LEGS, selectDraft, useStrategies } from './store';

const c = (o: Partial<OptionContract> = {}): OptionContract => ({
  contract: 'AAA100C',
  strike: 100,
  last: 5,
  bid: 4.9,
  ask: 5.1,
  change: null,
  volume: null,
  openInterest: null,
  iv: 0.25,
  itm: false,
  ...o,
});

beforeEach(() => useStrategies.setState({ drafts: {}, saved: [] }));

describe('legFromCell', () => {
  it('sells one contract at the bid and buys one at the ask', () => {
    expect(legFromCell('call', c(), 'bid', '2026-12-19')).toEqual({
      kind: 'call',
      qty: -1,
      strike: 100,
      expiry: '2026-12-19',
      premium: 4.9,
      iv: 0.25,
    });
    expect(legFromCell('put', c(), 'ask', '2026-12-19')).toMatchObject({
      kind: 'put',
      qty: 1,
      premium: 5.1,
    });
  });

  it('needs a positive quote and an expiry, and leaves dead IV out', () => {
    expect(quoteOf(c({ bid: 0 }), 'bid')).toBeNull();
    expect(legFromCell('call', c({ ask: null }), 'ask', '2026-12-19')).toBeNull();
    expect(legFromCell('call', c(), 'ask', null)).toBeNull();
    expect(legFromCell('call', c({ iv: 0.005 }), 'ask', 'x')).not.toHaveProperty('iv');
  });
});

describe('addPick', () => {
  it('adds the picked quote to the symbol draft', () => {
    const leg = addPick('AAA', legFromCell('call', c(), 'bid', '2026-12-19')!);
    expect(leg?.qty).toBe(-1);
    expect(selectDraft('AAA')(useStrategies.getState())?.legs[0]).toMatchObject({
      kind: 'call',
      qty: -1,
      premium: 4.9,
      expiry: '2026-12-19',
    });
  });

  it('raises the quantity of the same contract on the same side, else adds a leg', () => {
    const pick = (quote: 'bid' | 'ask', o: Partial<OptionContract> = {}) =>
      addPick('AAA', legFromCell('call', c(o), quote, '2026-12-19')!);
    pick('ask');
    expect(pick('ask', { ask: 9 })?.qty).toBe(2);
    pick('bid');
    expect(
      selectDraft('AAA')(useStrategies.getState())?.legs.map((l) => [l.qty, l.premium]),
    ).toEqual([
      [2, 5.1],
      [-1, 4.9],
    ]);
  });

  it('refuses a new leg at the cap', () => {
    for (let i = 1; i <= MAX_LEGS; i++)
      addPick('AAA', legFromCell('call', c({ strike: i }), 'ask', '2026-12-19')!);
    expect(addPick('AAA', legFromCell('call', c(), 'bid', '2026-12-19')!)).toBeNull();
  });
});
