import { historicalFxFromSeries } from '@tickerglass/portfolio';
import { describe, expect, it, vi } from 'vitest';
import { MAX_DAILY_BARS } from './barsPlan';
import { cachedCloses, loadFxHistory, planFxHistory } from './fxHistory';
import { moneyDigits, tone } from './fmt';

const NOW = Date.parse('2026-01-02T00:00:00Z');
const row = (time: string, currency: string) => ({ time, currency });
const day = (iso: string) => Date.parse(`${iso}T00:00:00Z`) / 1000;

describe('planFxHistory', () => {
  it('is null when every transaction is in the base currency or there are none', () => {
    expect(planFxHistory([], 'USD', NOW)).toBeNull();
    expect(planFxHistory([row('2025-01-02T00:00:00Z', 'USD')], 'USD', NOW)).toBeNull();
  });

  it('plans one pair per foreign currency, deep enough for the first transaction', () => {
    const plan = planFxHistory(
      [
        row('2025-12-02T00:00:00Z', 'EUR'),
        row('2025-06-02T00:00:00Z', 'GBP'),
        row('2025-06-03T00:00:00Z', 'USD'),
        row('2025-07-01T00:00:00Z', 'EUR'),
      ],
      'USD',
      NOW,
    );
    expect(plan?.fx).toEqual([
      { ccy: 'EUR', symbol: 'EURUSD=X' },
      { ccy: 'GBP', symbol: 'GBPUSD=X' },
    ]);
    // 214 calendar days back to 2025-06-02, plus the lead.
    expect(plan?.limit).toBe(224);
  });

  it('bounds the depth', () => {
    const plan = planFxHistory([row('1990-01-02T00:00:00Z', 'EUR')], 'USD', NOW);
    expect(plan?.limit).toBe(MAX_DAILY_BARS);
  });
});

describe('loadFxHistory', () => {
  it('keys series by currency and leaves out a failing pair', async () => {
    const plan = planFxHistory(
      [row('2025-12-02T00:00:00Z', 'EUR'), row('2025-12-02T00:00:00Z', 'GBP')],
      'USD',
      NOW,
    )!;
    const fetch = vi.fn(async (symbol: string) => {
      if (symbol === 'GBPUSD=X') throw new Error('boom');
      return [{ t: day('2025-12-02'), c: 1.1 }];
    });
    const { series, failed } = await loadFxHistory(plan, fetch);
    expect(Object.keys(series)).toEqual(['EUR']);
    expect(failed).toEqual(['GBPUSD=X']);
    expect(fetch).toHaveBeenCalledWith('EURUSD=X', plan.limit);
    // And the lookup built from it: found for EUR, unknown (fallback) for GBP.
    const hist = historicalFxFromSeries(series);
    expect(hist('EUR', '2025-12-05T10:00:00Z')).toBe(1.1);
    expect(hist('GBP', '2025-12-05T10:00:00Z')).toBeUndefined();
  });
});

describe('cachedCloses', () => {
  it('shares one request per symbol for the same or a smaller limit, per UTC day', async () => {
    let now = NOW;
    const inner = vi.fn(async () => [{ t: 1, c: 1 }]);
    const cached = cachedCloses(inner, () => now);
    await cached('EURUSD=X', 100);
    await cached('EURUSD=X', 50);
    expect(inner).toHaveBeenCalledTimes(1);
    await cached('EURUSD=X', 200);
    expect(inner).toHaveBeenCalledTimes(2);
    await cached('GBPUSD=X', 100);
    expect(inner).toHaveBeenCalledTimes(3);
    now += 86_400_000;
    await cached('EURUSD=X', 100);
    expect(inner).toHaveBeenCalledTimes(4);
  });

  it('does not cache a failure', async () => {
    const inner = vi.fn().mockRejectedValueOnce(new Error('x')).mockResolvedValue([]);
    const cached = cachedCloses(inner, () => NOW);
    await expect(cached('A', 10)).rejects.toThrow('x');
    await Promise.resolve();
    await expect(cached('A', 10)).resolves.toEqual([]);
    expect(inner).toHaveBeenCalledTimes(2);
  });
});

describe('tone precision', () => {
  it('leaves values that round to zero uncoloured', () => {
    expect(tone(0.004, 2)).toBe('');
    expect(tone(-0.004, moneyDigits('USD'))).toBe('');
    expect(tone(0.4, moneyDigits('JPY'))).toBe('');
    expect(tone(0.6, moneyDigits('JPY'))).toBe('pf-up');
    expect(tone(-1.5, 2)).toBe('pf-down');
  });
});
