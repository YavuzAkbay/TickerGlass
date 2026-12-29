import { describe, expect, it } from 'vitest';
import { fieldLabel } from '../rules/rules';
import type { FieldType, RuleOp } from '../server/types';
import { parseCondition, parseFields, suggestFields } from './parse';

const CMP: RuleOp[] = ['>', '<', '>=', '<=', 'between'];
const def = (id: string, type: FieldType = 'number', available = true, ops = CMP) => ({
  id,
  type,
  available,
  ops,
});

const FIELDS = parseFields(
  [
    def('last'),
    def('chg1d', 'percent'),
    def('volume', 'int'),
    def('relVol'),
    def('perf1m', 'percent'),
    def('rsi14'),
    def('rsi14W'),
    def('sma200'),
    def('pctVsSma200', 'percent'),
    def('pctOffHi52', 'percent'),
    def('mcap', 'money'),
    def('pe'),
    def('fwdPe'),
    def('divYield', 'percent'),
    def('beta', 'number', false),
    def('insiderBuyers90d', 'int', true, [...CMP, '=']),
    def('smaCross', 'enum', true, ['=', 'in']),
  ],
  fieldLabel,
);

const parse = (text: string) => parseCondition(text, FIELDS);
const rule = (field: string, op: RuleOp, value: number | [number, number]) => ({
  ok: true,
  field,
  op,
  value,
});

describe('parseCondition', () => {
  it.each([
    ['RSI below 35', rule('rsi14', '<', 35)],
    ['RSI(14) < 30', rule('rsi14', '<', 30)],
    ['weekly rsi above 50', rule('rsi14W', '>', 50)],
    ['dividend above 3', rule('divYield', '>', 3)],
    ['dividend yield at least 3%', rule('divYield', '>=', 3)],
    ['market cap over 200B', rule('mcap', '>', 2e11)],
    ['market cap over $1.5 trillion', rule('mcap', '>', 1.5e12)],
    ['cap under 200', rule('mcap', '<', 2e11)],
    ['P/E between 5 and 20', rule('pe', 'between', [5, 20])],
    ['pe 5-20', rule('pe', 'between', [5, 20])],
    ['forward p/e 30 or less', rule('fwdPe', '<=', 30)],
    ['price between 20 and 1,500', rule('last', 'between', [20, 1500])],
    ['volume above 2m', rule('volume', '>', 2e6)],
    ['relative volume more than 1.5x', rule('relVol', '>', 1.5)],
    ['1-month return above -5', rule('perf1m', '>', -5)],
    ['down more than 5% today', rule('chg1d', '<', -5)],
    ['vs 200 day average above 0', rule('pctVsSma200', '>', 0)],
    ['sma200 below 40', rule('sma200', '<', 40)],
    ['within 5% of the 52-week high', rule('pctOffHi52', '>=', -5)],
    ['off 52 week high less than 10', rule('pctOffHi52', '>', -10)],
    ['from 52-week high above -5', rule('pctOffHi52', '>', -5)],
    ['insider buyers = 2', rule('insiderBuyers90d', '=', 2)],
    ['Mkt cap > 10B', rule('mcap', '>', 1e10)],
  ])('%s', (text, expected) => {
    expect(parse(text)).toEqual(expected);
  });

  it.each([
    ['', 'empty'],
    ['sunshine above 3', 'field'],
    ['RSI below', 'number'],
    ['RSI 35', 'direction'],
    ['RSI between 5', 'direction'],
    ['rsi above 30 below 70', 'number'],
    ['price above sma200', 'words'],
    ['monthly volume above 5', 'words'],
    ['change above 5b', 'number'],
    ['beta above 1', 'unavailable'],
    ['dividend = 3', 'op'],
  ])('refuses “%s” (%s)', (text, reason) => {
    expect(parse(text)).toMatchObject({ ok: false, reason });
  });
});

describe('suggestFields', () => {
  it('offers matching names while the field is typed', () => {
    expect(suggestFields('divid', FIELDS).map((f) => f.id)).toEqual(['divYield']);
    expect(suggestFields('rsi', FIELDS).map((f) => f.id)).toEqual(['rsi14', 'rsi14W']);
  });
  it('stops once a number or a direction is there, and hides unavailable fields', () => {
    expect(suggestFields('rsi below 3', FIELDS)).toEqual([]);
    expect(suggestFields('rsi above', FIELDS)).toEqual([]);
    expect(suggestFields('beta', FIELDS)).toEqual([]);
    expect(suggestFields('', FIELDS)).toEqual([]);
  });
});
