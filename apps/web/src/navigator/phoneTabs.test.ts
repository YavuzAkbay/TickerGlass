import { describe, expect, it } from 'vitest';
import { phoneTabs } from './phoneTabs';

const RAIL = ['watchlist', 'screener', 'overview', 'hotlists', 'alerts', 'portfolio', 'ai'];

describe('phoneTabs', () => {
  it('puts the most used sections first', () => {
    expect(phoneTabs(RAIL, 0).order).toEqual([
      'watchlist',
      'alerts',
      'portfolio',
      'ai',
      'screener',
      'overview',
      'hotlists',
    ]);
  });
  it('keeps a slot for More only when not everything fits', () => {
    expect(phoneTabs(RAIL, 7 * 44 + 8).shown).toBe(7);
    expect(phoneTabs(RAIL, 5 * 44 + 8).shown).toBe(4);
    expect(phoneTabs(RAIL, 0).shown).toBe(7);
  });
  it('skips sections that are not there', () => {
    expect(phoneTabs(['watchlist', 'alerts', 'notes'], 500).order).toEqual([
      'watchlist',
      'alerts',
      'notes',
    ]);
  });
});
