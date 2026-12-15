import { describe, expect, it } from 'vitest';
import {
  currentYield,
  forecast,
  incomeTotals,
  liveFallbackCount,
  rateResolver,
  receivedByPeriod,
  receivedBySymbol,
  withholdingRatios,
  yieldOnCost,
} from './income';
import type { LedgerFlow } from './ledger';

let n = 0;
/** A dividend flow: `amount` is net, `withholding` the tax taken. Local-noon timestamps by default. */
function div(
  time: string,
  symbol: string,
  amount: number,
  o: Partial<LedgerFlow> = {},
): LedgerFlow {
  return {
    txId: `d${++n}`,
    time,
    kind: 'dividend',
    symbol,
    currency: 'USD',
    amount,
    withholding: 0,
    crossCurrency: false,
    ...o,
  };
}
/** ISO instant of a local date and time (the test is timezone independent). */
const local = (y: number, m: number, d: number, h = 12, min = 0) =>
  new Date(y, m - 1, d, h, min).toISOString();

const usd = rateResolver('USD', undefined, () => undefined);
const rates: Record<string, number> = { EUR: 1.1, GBP: 1.25 };
const eur = rateResolver(
  'USD',
  (c) => rates[c],
  () => undefined,
);

describe('rateResolver', () => {
  it('1 for the base, historical first, then live, else null', () => {
    const r = rateResolver(
      'USD',
      (c) => (c === 'EUR' ? 1.1 : undefined),
      (c) => (c === 'GBP' ? 1.3 : null),
    );
    expect(r('USD', 'x')).toBe(1);
    expect(r('EUR', 'x')).toBe(1.1);
    expect(r('GBP', 'x')).toBe(1.3);
    expect(r('JPY', 'x')).toBeNull();
  });
});

describe('receivedByPeriod', () => {
  it('sums gross, net and withholding per local month and year', () => {
    const flows = [
      div(local(2025, 3, 10), 'A', 85, { withholding: 15 }),
      div(local(2025, 3, 20), 'B', 10),
      div(local(2025, 12, 31, 23, 30), 'A', 50),
      div(local(2026, 1, 1, 0, 30), 'A', 20),
    ];
    const r = receivedByPeriod(flows, usd);
    expect(r.months.map((m) => m.key)).toEqual(['2025-03', '2025-12', '2026-01']);
    expect(r.months[0]).toEqual({ key: '2025-03', gross: 110, net: 95, withholding: 15 });
    expect(r.years).toEqual([
      { key: '2025', gross: 160, net: 145, withholding: 15 },
      { key: '2026', gross: 20, net: 20, withholding: 0 },
    ]);
    expect(r.missingFx).toBe(0);
  });

  it('converts a cross-currency dividend at its own date and counts a missing rate', () => {
    const flows = [
      div(local(2025, 5, 5), 'A', 90, { currency: 'EUR', withholding: 10 }),
      div(local(2025, 5, 6), 'A', 40, { currency: 'JPY' }),
    ];
    const r = receivedByPeriod(flows, eur);
    expect(r.months).toEqual([
      { key: '2025-05', gross: 100 * 1.1, net: 90 * 1.1, withholding: 10 * 1.1 },
    ]);
    expect(r.missingFx).toBe(1);
  });

  it('ignores interest, fees and invalid dates', () => {
    const flows = [div(local(2025, 5, 5), 'A', 5, { kind: 'interest' }), div('not a date', 'A', 5)];
    expect(receivedByPeriod(flows, usd)).toEqual({ months: [], years: [], missingFx: 0 });
  });
});

describe('incomeTotals', () => {
  const now = new Date(2026, 5, 15, 12).getTime();
  it('splits trailing 12 months, year to date and all time', () => {
    const flows = [
      div(local(2024, 6, 1), 'A', 1), // older than 365 days
      div(local(2025, 6, 20), 'A', 10, { withholding: 2 }), // inside the window
      div(local(2025, 6, 10), 'A', 100), // just outside (365 days + 5)
      div(local(2026, 2, 1), 'A', 30),
      div(local(2026, 9, 1), 'A', 7), // after now: all time only
    ];
    const t = incomeTotals(flows, usd, now);
    expect(t.trailing12m).toEqual({ gross: 42, net: 40, withholding: 2 });
    expect(t.ytd).toEqual({ gross: 30, net: 30, withholding: 0 });
    expect(t.allTime).toEqual({ gross: 150, net: 148, withholding: 2 });
  });

  it('counts dividends with no rate', () => {
    const t = incomeTotals([div(local(2026, 1, 1), 'A', 5, { currency: 'JPY' })], eur, now);
    expect(t.missingFx).toBe(1);
    expect(t.allTime.net).toBe(0);
  });
});

describe('receivedBySymbol and withholdingRatios', () => {
  const now = new Date(2026, 5, 15, 12).getTime();
  const since = now - 365 * 86_400_000;
  const flows = [
    div(local(2026, 1, 1), 'A', 80, { withholding: 20 }),
    div(local(2026, 2, 1), 'A', 40, { currency: 'EUR', withholding: 10 }),
    div(local(2026, 3, 1), 'B', 5),
    div(local(2024, 3, 1), 'B', 5),
  ];
  it('groups the window by symbol', () => {
    const r = receivedBySymbol(flows, eur, since, now);
    expect(r['A']?.net).toBeCloseTo(80 + 40 * 1.1, 9);
    expect(r['B']).toEqual({ gross: 5, net: 5, withholding: 0 });
  });
  it('ratio of withholding to gross, in the base', () => {
    const r = withholdingRatios(flows, eur);
    expect(r['A']).toBeCloseTo((20 + 10 * 1.1) / (100 + 50 * 1.1), 9);
    expect(r['B']).toBe(0);
  });
});

describe('forecast', () => {
  // Wednesday 15 July 2026, 12:00 UTC.
  const now = Date.UTC(2026, 6, 15, 12);
  const sec = (y: number, m: number, d: number) => Date.UTC(y, m - 1, d) / 1000;
  const pos = (symbol: string, quantity: number, currency = 'USD', unit?: number) => ({
    symbol,
    currency,
    quantity,
    ...(unit === undefined ? {} : { unit }),
  });
  const rate = (c: string) => (c === 'USD' ? 1 : rates[c]);

  it('projects each ex-date of the last 365 days one year ahead, times the quantity', () => {
    const f = forecast(
      {
        A: [
          { t: sec(2025, 8, 1), amount: 0.5 }, // -> Aug 2026
          { t: sec(2025, 11, 1), amount: 0.5 }, // -> Nov 2026
          { t: sec(2026, 2, 1), amount: 0.6 }, // -> Feb 2027
          { t: sec(2025, 7, 10), amount: 9 }, // older than 365 days: ignored
          { t: sec(2026, 7, 20), amount: 9 }, // after now: ignored
          { t: sec(2026, 5, 1), amount: null }, // null amount: ignored
        ],
      },
      [pos('A', 100)],
      rate,
      now,
      () => 0.15,
    );
    expect(f.months).toHaveLength(13);
    expect(f.months[0]?.key).toBe('2026-07');
    expect(f.months[12]?.key).toBe('2027-07');
    const by = Object.fromEntries(f.months.map((m) => [m.key, m]));
    expect(by['2026-08']?.gross).toBeCloseTo(50, 9);
    expect(by['2026-11']?.gross).toBeCloseTo(50, 9);
    expect(by['2027-02']?.gross).toBeCloseTo(60, 9);
    expect(f.gross).toBeCloseTo(160, 9);
    expect(f.net).toBeCloseTo(136, 9);
    expect(f.bySymbol).toEqual([{ symbol: 'A', count: 3, gross: f.gross, net: f.net }]);
    expect(f.noData).toEqual([]);
  });

  it('converts to base, applies a sub-unit factor and sorts by gross', () => {
    const f = forecast(
      {
        UK: [{ t: sec(2026, 3, 1), amount: 20 }], // 20 pence
        DE: [{ t: sec(2026, 3, 1), amount: 1 }],
      },
      [pos('UK', 1000, 'GBP', 0.01), pos('DE', 10, 'EUR')],
      rate,
      now,
    );
    // UK: 20p * 0.01 * 1000 = 200 GBP = 250 USD; DE: 10 EUR = 11 USD.
    expect(f.bySymbol.map((s) => [s.symbol, +s.gross.toFixed(6)])).toEqual([
      ['UK', 250],
      ['DE', 11],
    ]);
  });

  it('lists no-data symbols, zero quantity and missing rates', () => {
    const f = forecast(
      {
        NONE: [],
        OLD: [{ t: sec(2024, 1, 1), amount: 1 }],
        ZERO: [{ t: sec(2026, 3, 1), amount: 1 }],
        JP: [{ t: sec(2026, 3, 1), amount: 1 }],
      },
      [pos('NONE', 1), pos('OLD', 1), pos('ZERO', 0), pos('FAILED', 1), pos('JP', 5, 'JPY')],
      rate,
      now,
    );
    expect(f.noData).toEqual(['NONE', 'OLD', 'FAILED']);
    expect(f.missingFx).toEqual(['JP']);
    expect(f.gross).toBe(0);
    expect(f.bySymbol).toEqual([]);
  });

  it('keys the projected month on the UTC day of the provider stamp', () => {
    // A stamp at 23:00 UTC on 31 Aug is the next session day (barDay +6h): 1 Sep.
    const f = forecast(
      { A: [{ t: Date.UTC(2025, 7, 31, 23) / 1000, amount: 1 }] },
      [pos('A', 1)],
      rate,
      now,
    );
    expect(f.months.find((m) => m.gross > 0)?.key).toBe('2026-09');
  });
});

describe('yield helpers', () => {
  it('percent of cost or value, null without a positive denominator', () => {
    expect(yieldOnCost(50, 1000)).toBe(5);
    expect(currentYield(50, 2000)).toBe(2.5);
    expect(yieldOnCost(50, 0)).toBeNull();
    expect(currentYield(50, null)).toBeNull();
    expect(yieldOnCost(Number.NaN, 100)).toBeNull();
  });
});

describe('liveFallbackCount', () => {
  const flows = [
    div(local(2025, 5, 5), 'A', 1, { currency: 'EUR' }),
    div(local(2025, 5, 6), 'A', 1, { currency: 'GBP' }),
    div(local(2025, 5, 7), 'A', 1), // base
    div(local(2025, 5, 8), 'A', 1, { currency: 'JPY' }), // no rate at all: not counted
    div(local(2025, 5, 9), 'A', 1, { kind: 'interest', currency: 'EUR' }),
  ];
  const live = (c: string) => ({ EUR: 1.2, GBP: 1.3 })[c];
  it("counts foreign dividends that only have today's rate", () => {
    expect(liveFallbackCount(flows, 'USD', (c) => (c === 'EUR' ? 1.1 : undefined), live)).toBe(1);
  });
  it('is zero without a history lookup', () => {
    expect(liveFallbackCount(flows, 'USD', undefined, live)).toBe(0);
  });
});
