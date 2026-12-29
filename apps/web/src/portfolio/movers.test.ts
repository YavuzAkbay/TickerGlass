import type { ValuationRow } from '@tickerglass/portfolio';
import { describe, expect, it } from 'vitest';
import { movers } from './movers';

const row = (symbol: string, dayChangeBase: number | null) =>
  ({ symbol, dayChangeBase }) as ValuationRow;

describe('movers', () => {
  it('sorts by money, adds up a symbol held twice and drops the unpriced', () => {
    expect(movers([row('A', -5), row('B', 10), row('C', null), row('A', 2)])).toEqual([
      { symbol: 'B', value: 10 },
      { symbol: 'A', value: -3 },
    ]);
  });
});
