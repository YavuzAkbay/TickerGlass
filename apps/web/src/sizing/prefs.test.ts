import { describe, expect, it } from 'vitest';
import {
  parseSizingPrefs,
  positionStyleFromPrefs,
  resolveAccount,
  SIZING_DEFAULTS,
  shouldStoreValue,
} from './prefs';

describe('parseSizingPrefs', () => {
  it('defaults on junk and keeps valid fields independently', () => {
    expect(parseSizingPrefs('x')).toEqual(SIZING_DEFAULTS);
    expect(parseSizingPrefs(null)).toEqual(SIZING_DEFAULTS);
    const p = parseSizingPrefs({ risk: 2, riskUnit: 'nope', lotSize: 0, accountSize: -5 });
    expect(p.risk).toBe(2);
    expect(p.riskUnit).toBe('percent');
    expect(p.lotSize).toBe(1);
    expect(p.accountSize).toBe(SIZING_DEFAULTS.accountSize);
  });

  it('keeps a portfolio value only when positive', () => {
    expect(parseSizingPrefs({ portfolioValue: 0, portfolioValueAt: 5 }).portfolioValue).toBeNull();
    const p = parseSizingPrefs({ portfolioValue: 5000, portfolioValueAt: 7 });
    expect([p.portfolioValue, p.portfolioValueAt]).toEqual([5000, 7]);
  });
});

describe('positionStyleFromPrefs', () => {
  it('is empty until defaults were saved', () => {
    expect(positionStyleFromPrefs(SIZING_DEFAULTS)).toEqual({});
  });

  it('uses the portfolio value when that is the source, else the manual size', () => {
    const p = { ...SIZING_DEFAULTS, configured: true, wholeUnits: false, lotSize: 10 };
    expect(positionStyleFromPrefs(p)).toEqual({
      accountSize: 10000,
      risk: 1,
      riskUnit: 'percent',
      lotSize: 10,
      wholeUnits: false,
    });
    const q = { ...p, accountSource: 'portfolio' as const, portfolioValue: 52_345.678 };
    expect(positionStyleFromPrefs(q).accountSize).toBe(52_345.68);
    expect(resolveAccount({ ...q, portfolioValue: null })).toBe(10000);
  });
});

describe('shouldStoreValue', () => {
  const p = { portfolioId: 'a', portfolioValue: 1000 as number | null };
  it('writes only for the saved portfolio and a move above 0.5%', () => {
    expect(shouldStoreValue(p, 'b', 2000)).toBe(false);
    expect(shouldStoreValue(p, 'a', 1004)).toBe(false);
    expect(shouldStoreValue(p, 'a', 1006)).toBe(true);
    expect(shouldStoreValue({ ...p, portfolioValue: null }, 'a', 5)).toBe(true);
  });
});
