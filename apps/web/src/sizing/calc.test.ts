import { describe, expect, it } from 'vitest';
import { sizePosition, type SizeInput } from './calc';

const base: SizeInput = {
  entry: 100,
  stop: 95,
  account: 10_000,
  risk: 1,
  riskUnit: 'percent',
  lotSize: 1,
  wholeUnits: true,
};

describe('sizePosition', () => {
  it('sizes a long from the stop distance', () => {
    const r = sizePosition({ ...base, target: 115 });
    expect(r).toEqual({
      ok: true,
      result: {
        side: 'long',
        qty: 20,
        riskAmount: 100,
        positionValue: 2000,
        accountPercent: 20,
        lossAmount: 100,
        profitAmount: 300,
        riskReward: 3,
        targetIgnored: false,
        needsMargin: false,
      },
    });
  });

  it('short side, whole units and currency risk', () => {
    const r = sizePosition({ ...base, stop: 107, risk: 100, riskUnit: 'currency' });
    expect(r.ok && r.result.side).toBe('short');
    expect(r.ok && r.result.qty).toBe(14); // 100 / 7 = 14.28
    expect(r.ok && r.result.profitAmount).toBeNull();
    expect(r.ok && r.result.riskReward).toBeNull();
    const frac = sizePosition({
      ...base,
      stop: 107,
      risk: 100,
      riskUnit: 'currency',
      wholeUnits: false,
    });
    expect(frac.ok && frac.result.qty).toBeCloseTo(100 / 7, 9);
  });

  it('ignores a target on the loss side', () => {
    const r = sizePosition({ ...base, target: 90 });
    expect(r.ok && r.result.targetIgnored).toBe(true);
    expect(r.ok && r.result.riskReward).toBeNull();
    expect(r.ok && r.result.profitAmount).toBeNull();
    const s = sizePosition({ ...base, stop: 107, target: 110 });
    expect(s.ok && s.result.targetIgnored).toBe(true);
  });

  it('flags a position larger than the account', () => {
    const r = sizePosition({ ...base, stop: 99, risk: 5 }); // risk 500 / 1 = 500 units = 50000
    expect(r.ok && r.result.needsMargin).toBe(true);
  });

  it('rejects invalid input with a reason', () => {
    expect(sizePosition({ ...base, stop: 100 })).toEqual({
      ok: false,
      reason: 'Stop must differ from entry.',
    });
    expect(sizePosition({ ...base, account: 0 }).ok).toBe(false);
    expect(sizePosition({ ...base, entry: NaN }).ok).toBe(false);
    expect(sizePosition({ ...base, stop: NaN }).ok).toBe(false);
    expect(sizePosition({ ...base, lotSize: 0 }).ok).toBe(false);
    expect(sizePosition({ ...base, risk: -1 }).ok).toBe(false);
  });
});
