import { describe, expect, it } from 'vitest';
import { symbolChoices } from './paletteSymbols';

const row = (symbol: string) => ({ symbol, name: symbol, exchange: null, type: null });
const labels = (...args: Parameters<typeof symbolChoices>) =>
  symbolChoices(...args).map((c) => c.result?.symbol ?? `typed:${c.typed}`);

describe('symbolChoices', () => {
  it('leads with suggestions and keeps the typed text last', () => {
    expect(labels([row('BTC-USD'), row('IBIT')], 'BITCOIN')).toEqual([
      'BTC-USD',
      'IBIT',
      'typed:BITCOIN',
    ]);
  });
  it('puts a listed ticker first without repeating it', () => {
    expect(labels([row('GC=F'), row('GOLD')], 'GOLD')).toEqual(['GOLD', 'GC=F']);
  });
  it('offers only the typed ticker while nothing is found', () => {
    expect(labels([], 'ZZZZ')).toEqual(['typed:ZZZZ']);
  });
  it('lists only results for a company name', () => {
    expect(labels([row('AAPL')], null)).toEqual(['AAPL']);
    expect(labels([], null)).toEqual([]);
  });
});
