import { describe, expect, it } from 'vitest';
import { HOTLIST_KINDS } from '../hotlists/kinds';
import { SECTORS } from './model';
import { hasSectors, moversScan, scanToRows, scanUniverse } from './movers';

const tech = SECTORS[0]!;

describe('moversScan', () => {
  it('leaves the plain last close ranking to the hotlist API', () => {
    for (const kind of HOTLIST_KINDS) expect(moversScan(kind, 'stocks', null, null)).toBeNull();
    expect(moversScan('gainers', 'stocks', null, '1D')).toBeNull();
  });

  it('ranks by the period, positive for gainers and negative for losers', () => {
    expect(moversScan('gainers', 'list:sp500', null, '1W')).toMatchObject({
      universe: { kind: 'list', id: 'sp500' },
      filter: { rules: [{ field: 'perf1w', op: '>', value: 0 }] },
      sort: { field: 'perf1w', dir: 'desc' },
      fields: ['last', 'chg1d', 'perf1w'],
    });
    expect(moversScan('losers', 'stocks', null, 'YTD')).toMatchObject({
      filter: { rules: [{ field: 'perfYtd', op: '<', value: 0 }] },
      sort: { field: 'perfYtd', dir: 'asc' },
    });
  });

  it('adds the sector to a hotlist ranking', () => {
    expect(moversScan('oversold', 'stocks', tech, null)).toMatchObject({
      filter: {
        rules: [
          { field: 'rsi14', op: '<', value: 30 },
          { field: 'sector', op: 'in', value: ['Technology', 'Information Technology'] },
        ],
      },
      sort: { field: 'rsi14', dir: 'asc' },
    });
    for (const kind of HOTLIST_KINDS) expect(moversScan(kind, 'stocks', tech, null)).not.toBeNull();
  });

  it('knows which universes have sectors', () => {
    expect(hasSectors('list:ndx100')).toBe(true);
    expect(hasSectors('stocks')).toBe(true);
    expect(hasSectors('crypto')).toBe(false);
    expect(scanUniverse('etfs')).toEqual({ kind: 'class', cls: 'etfs' });
  });

  it('turns scan rows into hotlist rows', () => {
    const row = {
      symbol: 'A',
      name: 'A Inc',
      cls: 'stocks' as const,
      group: '',
      exchange: null,
      stale: false,
      values: { last: 10, chg1d: null, perf1w: 4 },
    };
    expect(scanToRows([row], 'perf1w')).toEqual([
      { symbol: 'A', name: 'A Inc', value: 4, last: 10, chg1d: null },
    ]);
  });
});
