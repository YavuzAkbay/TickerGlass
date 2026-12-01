import { describe, expect, it } from 'vitest';
import type { FieldDef } from '../screener/server/types';
import { buildSpec, closestFields, fieldsReport, type BuildEnv } from './screenerTools';

const f = (id: string, over: Partial<FieldDef> = {}): FieldDef => ({
  id,
  category: 'price',
  type: 'number',
  unit: null,
  dimension: id,
  ops: ['>', '<', '>=', '<=', 'between'],
  crossable: false,
  available: true,
  enumValues: null,
  ...over,
});

const fields: FieldDef[] = [
  f('last', { dimension: 'money', ops: ['>', '<', '>=', '<=', 'between', 'crossesAbove'] }),
  f('sma200', { dimension: 'money', category: 'technical' }),
  f('rsi14', { category: 'technical' }),
  f('chg1d', { type: 'percent', category: 'performance' }),
  f('mcap', { type: 'money', category: 'fundamental' }),
  f('avgDollarVol30', { type: 'money', category: 'volume' }),
  f('sector', {
    category: 'meta',
    type: 'enum',
    ops: ['=', 'in'],
    enumValues: ['Technology', 'Energy'],
  }),
  f('pe', { category: 'fundamental', available: false }),
];
const env: BuildEnv = {
  fields,
  watchlists: [
    { id: 'w1', name: 'Tech' },
    { id: 'w2', name: 'Dup' },
    { id: 'w3', name: 'dup' },
  ],
  lists: [
    {
      id: 'sp500',
      name: 'S&P 500',
      kind: 'index',
      asOf: '2026-01-01',
      source: 'bundled',
      count: 500,
    },
  ],
};
const all = (...rules: unknown[]) => ({ op: 'and', rules });

describe('buildSpec', () => {
  it('accepts a valid screen and defaults universe, sort and limit', () => {
    const b = buildSpec(
      {
        filter: all(
          { field: 'rsi14', op: '<', value: 30 },
          { field: 'sector', op: '=', value: 'Technology' },
        ),
      },
      env,
    );
    expect(b.errors).toEqual([]);
    expect(b.spec).toMatchObject({
      schemaVersion: 1,
      universe: { kind: 'class', cls: 'stocks' },
      sort: { field: 'avgDollarVol30', dir: 'desc' },
    });
    expect(b.limit).toBe(10);
    expect(b.used).toEqual(['rsi14', 'sector']);
  });

  it('accepts field operands of the same dimension and formula rules', () => {
    const b = buildSpec(
      {
        filter: all(
          { field: 'last', op: '>', value: { field: 'sma200' } },
          { formula: 'last / sma200 - 1', op: '>', value: 0.1 },
        ),
        limit: 99,
      },
      env,
    );
    expect(b.errors).toEqual([]);
    expect(b.used).toEqual(['last', 'sma200']);
    expect(b.limit).toBe(25);
  });

  it('reports unknown fields with suggestions', () => {
    const b = buildSpec({ filter: all({ field: 'rsi', op: '<', value: 30 }) }, env);
    expect(b.spec).toBeNull();
    expect(b.errors[0]).toContain('unknown field "rsi"');
    expect(b.errors[0]).toContain('rsi14');
  });

  it('reports unavailable fields, bad ops and bad values', () => {
    const b = buildSpec(
      {
        filter: all(
          { field: 'pe', op: '<', value: 20 },
          { field: 'sector', op: '>', value: 1 },
          { field: 'sector', op: '=', value: 'Gold' },
          { field: 'rsi14', op: 'between', value: [60, 40] },
          { field: 'last', op: '>', value: { field: 'rsi14' } },
        ),
      },
      env,
    );
    expect(b.spec).toBeNull();
    expect(b.errors).toHaveLength(5);
    expect(b.errors[0]).toContain('no data');
    expect(b.errors[1]).toContain('not allowed');
    expect(b.errors[2]).toContain('Technology, Energy');
    expect(b.errors[3]).toContain('[low, high]');
    expect(b.errors[4]).toContain('same unit');
  });

  it('reports a malformed formula with the character it stopped at', () => {
    const b = buildSpec({ filter: all({ formula: 'last / ', op: '>', value: 1 }) }, env);
    expect(b.errors[0]).toContain('formula "last / "');
    expect(b.errors[0]).toContain('character');
  });

  it('reports structural problems instead of dropping nodes', () => {
    expect(buildSpec({}, env).errors[0]).toContain('filter is required');
    expect(buildSpec({ filter: { op: 'xor', rules: [] } }, env).errors[0]).toContain(
      '"and" or "or"',
    );
    expect(buildSpec({ filter: all('nope') }, env).errors[0]).toContain('must be an object');
    expect(buildSpec({ filter: all({ field: 'rsi14', op: '<' }) }, env).errors[0]).toContain(
      'value is missing',
    );
    expect(buildSpec({ filter: all() }, env).errors[0]).toContain('no rules');
  });

  it('limits nesting, rules and formulas', () => {
    const rule = { field: 'rsi14', op: '<', value: 30 };
    const deep = all(all(all(rule)));
    expect(buildSpec({ filter: deep }, env).errors[0]).toContain('nest');
    const many = all(...Array.from({ length: 51 }, () => rule));
    expect(buildSpec({ filter: many }, env).errors.join()).toContain('too many');
    const fx = all(...Array.from({ length: 11 }, () => ({ formula: 'last', op: '>', value: 1 })));
    expect(buildSpec({ filter: fx }, env).errors.join()).toContain('formulas');
  });

  it('resolves universes', () => {
    const base = { filter: all({ field: 'rsi14', op: '<', value: 30 }) };
    const u = (universe: unknown) => buildSpec({ ...base, universe }, env);
    expect(u({ kind: 'class', cls: 'ETFS' }).spec?.universe).toEqual({
      kind: 'class',
      cls: 'etfs',
    });
    expect(u({ kind: 'class', cls: 'bonds' }).errors[0]).toContain('universe.cls');
    expect(u({ kind: 'list', id: 'sp500' }).spec?.universe).toEqual({ kind: 'list', id: 'sp500' });
    expect(u({ kind: 'list', id: 'x' }).errors[0]).toContain('sp500');
    expect(u({ kind: 'watchlist', name: ' tech ' }).spec?.universe).toEqual({
      kind: 'watchlist',
      id: 'w1',
    });
    expect(u({ kind: 'watchlist', name: 'dup' }).errors[0]).toContain('several');
    expect(u({ kind: 'watchlist', name: 'none' }).errors[0]).toContain('Tech');
    expect(u({ kind: 'symbols', symbols: ['aapl', 'MSFT', 'aapl'] }).spec?.universe).toEqual({
      kind: 'symbols',
      symbols: ['AAPL', 'MSFT'],
    });
    expect(u({ kind: 'symbols', symbols: [] }).errors[0]).toContain('at least one');
    expect(
      u({ kind: 'symbols', symbols: Array.from({ length: 1001 }, (_, i) => `S${i}`) }).errors[0],
    ).toContain('1000');
  });

  it('checks the sort', () => {
    const base = { filter: all({ field: 'rsi14', op: '<', value: 30 }) };
    expect(buildSpec({ ...base, sort: { field: 'mcap', dir: 'desc' } }, env).spec?.sort).toEqual({
      field: 'mcap',
      dir: 'desc',
    });
    expect(buildSpec({ ...base, sort: { field: 'zzz', dir: 'desc' } }, env).errors[0]).toContain(
      'sort.field',
    );
    expect(buildSpec({ ...base, sort: { field: 'pe', dir: 'desc' } }, env).errors[0]).toContain(
      'no data',
    );
    expect(buildSpec({ ...base, sort: { field: 'mcap', dir: 'up' } }, env).errors[0]).toContain(
      'sort.dir',
    );
  });
});

describe('helpers', () => {
  it('lists available fields by category', () => {
    const r = fieldsReport(fields);
    expect(Object.keys(r.categories).sort()).toEqual([
      'fundamental',
      'meta',
      'performance',
      'price',
      'technical',
      'volume',
    ]);
    expect(JSON.stringify(r)).not.toContain('pe (');
    expect(r.categories.meta![0]).toContain('values Technology|Energy');
    expect(fieldsReport(fields, 'nope').note).toContain('categories');
    expect(Object.keys(fieldsReport(fields, 'Technical').categories)).toEqual(['technical']);
  });

  it('suggests close ids', () => {
    expect(closestFields('rsi', ['rsi14', 'rsi7', 'last'])).toEqual(['rsi7', 'rsi14']);
    expect(closestFields('', ['a'])).toEqual([]);
    expect(closestFields('zzz', ['a'])).toEqual([]);
  });
});
