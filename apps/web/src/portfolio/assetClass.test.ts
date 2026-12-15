import { describe, expect, it } from 'vitest';
import { assetClassKey } from './useClassification';

describe('assetClassKey', () => {
  it.each([
    ['EQUITY', 'stock'],
    ['etf', 'etf'],
    ['MUTUALFUND', 'fund'],
    ['CRYPTOCURRENCY', 'crypto'],
    ['CURRENCY', 'currency'],
    ['FUTURE', 'futures'],
    ['INDEX', 'index'],
    ['MOONSHOT', 'other'],
    ['', null],
    [null, null],
    [undefined, null],
  ])('%s -> %s', (type, want) => {
    expect(assetClassKey(type)).toBe(want);
  });
});
