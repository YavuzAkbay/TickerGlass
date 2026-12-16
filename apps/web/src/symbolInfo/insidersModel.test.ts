import { describe, expect, it } from 'vitest';
import type { InsiderTrade } from '../api/insiders';
import {
  codeLabel,
  filterTrades,
  hasActivity,
  isOpenMarket,
  netDirection,
  tradeValue,
} from './insidersModel';

const tr = (over: Partial<InsiderTrade>): InsiderTrade => ({
  accession: 'a',
  filed: '2026-01-02',
  date: '2026-01-01',
  t: 1000,
  owner: 'x',
  role: null,
  code: 'P',
  acquired: true,
  shares: 10,
  price: 2,
  value: null,
  owned_after: null,
  derivative: false,
  url: null,
  ...over,
});

describe('insidersModel', () => {
  it('open-market means P / S and not derivative', () => {
    expect(isOpenMarket(tr({}))).toBe(true);
    expect(isOpenMarket(tr({ code: 'S' }))).toBe(true);
    expect(isOpenMarket(tr({ code: 'A' }))).toBe(false);
    expect(isOpenMarket(tr({ derivative: true }))).toBe(false);
  });

  it('filterTrades narrows only when asked', () => {
    const rows = [tr({}), tr({ code: 'M' }), tr({ code: 'S' })];
    expect(filterTrades(rows, true)).toHaveLength(2);
    expect(filterTrades(rows, false)).toHaveLength(3);
  });

  it('labels codes and falls back to the raw code', () => {
    expect(codeLabel(tr({}))).toBe('Buy');
    expect(codeLabel(tr({ code: 'S' }))).toBe('Sell');
    expect(codeLabel(tr({ code: 'J' }))).toBe('J');
    expect(codeLabel(tr({ derivative: true }))).toBe('Buy (deriv.)');
  });

  it('values a trade from the reported value, else shares x price', () => {
    expect(tradeValue(tr({ value: 7 }))).toBe(7);
    expect(tradeValue(tr({}))).toBe(20);
    expect(tradeValue(tr({ price: null }))).toBeNull();
  });

  it('summary helpers', () => {
    const s = {
      days: 90,
      buys: 1,
      sells: 0,
      buy_shares: 1,
      sell_shares: 0,
      buy_value: 5,
      sell_value: 0,
      net_value: 5,
      buyers: 1,
      sellers: 0,
    };
    expect(hasActivity(s)).toBe(true);
    expect(hasActivity({ ...s, buys: 0 })).toBe(false);
    expect(netDirection(s)).toBe('up');
    expect(netDirection({ net_value: -1 })).toBe('down');
    expect(netDirection({ net_value: 0 })).toBe('');
  });
});
