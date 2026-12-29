import { describe, expect, it } from 'vitest';
import { EMPTY_FILTERS } from '../model';
import { withConditionColumns } from '../page/conditionColumns';
import { parseGroup, serializeGroup, type EditRule } from '../rules/rules';
import type { FieldDef, Group } from '../server/types';
import {
  addCondition,
  BINS,
  fieldsOfDraft,
  formatValue,
  histogram,
  leftPerCard,
  rangeOfRule,
  rangeWord,
  ruleWithRange,
  SCALE,
  toPosition,
  toValue,
} from './conditions';
import { activeLive, applyTyped, liveLeft, withLiveBounds } from './liveConditions';

const def = (id: string, over: Partial<FieldDef> = {}): FieldDef => ({
  id,
  category: 'technical',
  type: 'number',
  unit: null,
  dimension: id,
  ops: ['>', '<', '>=', '<=', 'between'],
  crossable: false,
  available: true,
  enumValues: null,
  ...over,
});
const DEFS = new Map([
  ['rsi14', def('rsi14')],
  ['mcap', def('mcap', { type: 'money' })],
]);
const rsi: EditRule = { key: 'a', field: 'rsi14', op: '<', value: 30 };

describe('rule ranges', () => {
  it('reads plain number rules and refuses the rest', () => {
    expect(rangeOfRule(rsi, DEFS.get('rsi14'))).toEqual({ lo: null, hi: 30 });
    expect(rangeOfRule({ ...rsi, op: 'between', value: [1, 9] }, DEFS.get('rsi14'))).toEqual({
      lo: 1,
      hi: 9,
    });
    expect(rangeOfRule({ ...rsi, value: { field: 'mcap' } }, DEFS.get('rsi14'))).toBeNull();
    expect(rangeOfRule({ ...rsi, op: 'crossesAbove' }, DEFS.get('rsi14'))).toBeNull();
    expect(rangeOfRule(rsi, undefined)).toBeNull();
  });

  it('keeps the chosen one-sided operator and switches to between for two bounds', () => {
    const d = DEFS.get('rsi14')!;
    expect(ruleWithRange(rsi, d, { lo: null, hi: 40 })).toMatchObject({ op: '<', value: 40 });
    expect(ruleWithRange(rsi, d, { lo: 20, hi: null })).toMatchObject({ op: '>=', value: 20 });
    expect(ruleWithRange(rsi, d, { lo: 20, hi: 40 })).toMatchObject({
      op: 'between',
      value: [20, 40],
    });
    expect(ruleWithRange(rsi, d, { lo: null, hi: null }).value).toBeNull();
  });

  it('words a range', () => {
    expect(rangeWord({ lo: null, hi: 3 }, '<')).toBe('below');
    expect(rangeWord({ lo: 3, hi: null }, '>=')).toBe('atLeast');
    expect(rangeWord({ lo: 1, hi: 3 }, 'between')).toBe('range');
    expect(rangeWord({ lo: null, hi: null }, '<')).toBe('any');
    expect(formatValue('money', 2e11)).toBe('$200B');
    expect(formatValue('percent', -5)).toBe('-5%');
  });
});

describe('slider scale and histogram', () => {
  it('maps linear and log domains both ways', () => {
    const linear = { min: 0, max: 100, log: false };
    expect(toPosition(linear, 35)).toBe(350);
    expect(toValue(linear, 350)).toBe(35);
    const log = { min: 1e9, max: 1e12, log: true };
    expect(toValue(log, toPosition(log, 1e10))).toBeCloseTo(1e10, -8);
    expect(toPosition(log, 1)).toBe(0);
    expect(toPosition(log, 1e15)).toBe(SCALE);
    expect(toValue({ min: 0, max: 5, log: false }, 530, true)).toBe(3);
  });

  it('bins like the server', () => {
    expect(histogram([])).toBeNull();
    const h = histogram([28, 72])!;
    expect([h.min, h.max, h.log, h.bins.length]).toEqual([28, 72, false, BINS]);
    expect(h.bins[0]).toBe(1);
    expect(h.bins[BINS - 1]).toBe(1);
    expect(histogram([1, 10, 100, 1000])!.log).toBe(true);
  });
});

const filter: Group = {
  op: 'and',
  rules: [
    { field: 'rsi14', op: '<', value: 30 },
    { field: 'mcap', op: '>', value: 1e10 },
  ],
};

describe('drafts', () => {
  it('lines the counts up with the cards, skipping unfinished rules', () => {
    const root = parseGroup(filter);
    root.rules.splice(1, 0, { key: 'x', field: 'rsi14', op: '>', value: null });
    expect(leftPerCard(root, [5, 2], 9)).toEqual([5, 5, 2]);
    // Counts of another rule list are not shown.
    expect(leftPerCard(root, [5], 9)).toEqual([undefined, undefined, undefined]);
    expect(leftPerCard({ ...root, op: 'or' }, [5, 2], 9)).toEqual([
      undefined,
      undefined,
      undefined,
    ]);
  });

  it('adds a typed condition, replacing the range on the same field', () => {
    const next = addCondition(parseGroup(filter), { field: 'rsi14', op: '<', value: 40 }, DEFS)!;
    expect(serializeGroup(next)!.rules).toEqual([
      { field: 'rsi14', op: '<', value: 40 },
      filter.rules[1],
    ]);
    const more = addCondition(next, { field: 'pe', op: '<', value: 20 }, DEFS)!;
    expect(more.rules).toHaveLength(3);
  });

  it('narrows an OR root with AND instead of widening it', () => {
    const or = parseGroup({ ...filter, op: 'or' });
    const next = addCondition(or, { field: 'pe', op: '<', value: 20 }, DEFS)!;
    expect(serializeGroup(next)).toEqual({
      op: 'and',
      rules: [
        { ...filter, op: 'or' },
        { field: 'pe', op: '<', value: 20 },
      ],
    });
  });

  it('names the filtered fields, operands included', () => {
    const root = parseGroup({
      op: 'and',
      rules: [{ field: 'last', op: '>', value: { field: 'sma200' } }, filter],
    });
    expect(fieldsOfDraft(root)).toEqual(['last', 'sma200', 'rsi14', 'mcap']);
  });

  it('adds filtered fields as columns without repeating chosen ones', () => {
    expect(
      withConditionColumns<string>(
        ['name', 'mcap', 'trend'],
        ['chg1d', 'mcap', 'beta', 'nope'],
        (c) => c !== 'nope',
      ),
    ).toEqual(['name', 'mcap', 'changePercent', 'beta', 'trend']);
  });
});

describe('live conditions', () => {
  it('turns a typed condition into the bounds the live screener has', () => {
    const f = applyTyped(EMPTY_FILTERS, { ok: true, field: 'mcap', op: '>', value: 2e11 });
    expect(f.capMin).toBe(200);
    const g = applyTyped(f, { ok: true, field: 'chg1d', op: '<', value: -2 });
    expect([g.chgMin, g.chgMax]).toEqual([null, -2]);
    expect(activeLive(g)).toEqual(['mcap', 'chg1d']);
  });

  it('counts what is left after each bound, in card order', () => {
    const rows = [
      { symbol: 'A', name: 'A', rank: 1, group: 'g', cap: 500 },
      { symbol: 'B', name: 'B', rank: 2, group: 'g', cap: 300 },
      { symbol: 'C', name: 'C', rank: 3, group: 'g', cap: 1 },
    ];
    const quotes = { A: { symbol: 'A', last: 10 }, B: { symbol: 'B', last: 90 } };
    let f = withLiveBounds(EMPTY_FILTERS, 'last', { lo: 50, hi: null });
    f = withLiveBounds(f, 'mcap', { lo: 100e9, hi: null });
    expect(liveLeft(rows, quotes as never, f, null)).toEqual({ mcap: 2, last: 1 });
  });
});
