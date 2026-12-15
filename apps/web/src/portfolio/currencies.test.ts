import { describe, expect, it } from 'vitest';
import { currencyName, currencyOptions, isKnownCurrency } from './currencies';

describe('currencies', () => {
  it('knows the common codes, case-insensitively', () => {
    expect(isKnownCurrency('usd')).toBe(true);
    expect(isKnownCurrency('ABC')).toBe(false);
  });
  it('keeps a stored code outside the list selectable', () => {
    expect(currencyOptions('USD')[0]).toBe('USD');
    expect(currencyOptions('KWD')[0]).toBe('KWD');
    expect(currencyOptions('xx')).not.toContain('XX');
  });
  it('names currencies, falling back to the code', () => {
    expect(currencyName('EUR')).toMatch(/euro/i);
    expect(currencyName('ZZZ')).toBeTruthy();
  });
});
