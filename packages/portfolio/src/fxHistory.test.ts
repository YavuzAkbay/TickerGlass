import { describe, expect, it } from 'vitest';
import { barDay, historicalFxFromSeries } from './fxHistory';
import { computeLedger } from './ledger';
import { buy, mk, sell } from './testUtil';
import { valuate } from './valuate';

const day = (iso: string) => Date.parse(`${iso}T00:00:00Z`) / 1000;
const at = (iso: string) => `${iso}T15:00:00Z`;

describe('historicalFxFromSeries', () => {
  const hist = historicalFxFromSeries({
    EUR: [
      { t: day('2024-01-05'), c: 1.1 },
      { t: day('2024-01-03'), c: 1.05 },
      { t: day('2024-01-08'), c: 1.2 },
    ],
  });
  it('uses the close of the day, else the nearest previous one', () => {
    expect(hist('EUR', at('2024-01-03'))).toBe(1.05);
    expect(hist('EUR', at('2024-01-04'))).toBe(1.05);
    expect(hist('EUR', at('2024-01-06'))).toBe(1.1); // weekend
    expect(hist('EUR', at('2024-02-01'))).toBe(1.2); // after the last bar
  });
  it('is undefined before the first bar, for unknown currencies and bad times', () => {
    expect(hist('EUR', at('2024-01-02'))).toBeUndefined();
    expect(hist('GBP', at('2024-01-05'))).toBeUndefined();
    expect(hist('EUR', 'nope')).toBeUndefined();
  });
});

describe('bar day bucketing', () => {
  const sec = (iso: string) => Date.parse(iso) / 1000;
  it('puts a bar stamped at London midnight in summer (23:00 UTC the day before) on its session day', () => {
    expect(barDay(sec('2024-06-04T23:00:00Z'))).toBe(barDay(sec('2024-06-05T00:00:00Z')));
    expect(barDay(sec('2024-06-05T23:00:00Z'))).toBe(barDay(sec('2024-06-06T00:00:00Z')));
  });
  it('keeps UTC-midnight, Tokyo and US-session stamps on their own day', () => {
    const d = barDay(sec('2024-01-05T00:00:00Z'));
    expect(barDay(sec('2024-01-05T09:00:00Z'))).toBe(d); // LSE open
    expect(barDay(sec('2024-01-05T14:30:00Z'))).toBe(d); // NYSE open (winter)
    expect(barDay(sec('2024-07-05T13:30:00Z'))).toBe(barDay(sec('2024-07-05T00:00:00Z')));
  });
  it('a summer London-midnight FX bar serves a transaction on its own session day', () => {
    const hist = historicalFxFromSeries({
      GBP: [
        { t: sec('2024-06-04T23:00:00Z'), c: 1.27 }, // session of 2024-06-05
        { t: sec('2024-06-05T23:00:00Z'), c: 1.28 }, // session of 2024-06-06
      ],
    });
    expect(hist('GBP', '2024-06-05T10:00:00Z')).toBe(1.27);
    expect(hist('GBP', '2024-06-06T10:00:00Z')).toBe(1.28);
    expect(hist('GBP', '2024-06-04T10:00:00Z')).toBeUndefined();
  });
});

describe('valuate with historical FX', () => {
  const series = {
    EUR: [
      { t: day('2024-01-02'), c: 1.1 },
      { t: day('2024-02-01'), c: 1.2 },
      { t: day('2024-03-01'), c: 1.3 },
    ],
  };
  const hist = historicalFxFromSeries(series);
  const now = (c: string) => (c === 'EUR' ? 1.4 : undefined);
  const eur = { currency: 'EUR' };

  it('fixes cost basis at the buy date and splits unrealized into price and FX', () => {
    const l = computeLedger([buy(at('2024-01-02'), 'SAP', 10, 100, 0, eur)], {
      costMethod: 'fifo',
    });
    const v = valuate(l, { SAP: 110 }, now, 'USD', undefined, hist);
    const r = v.rows[0]!;
    expect(r.costBasisBase).toBeCloseTo(1100, 9); // 1000 EUR at 1.10
    expect(r.marketValueBase).toBeCloseTo(1540, 9); // 1100 EUR at 1.40
    expect(r.unrealizedBase).toBeCloseTo(440, 9);
    expect(r.unrealizedPriceBase).toBeCloseTo(100 * 1.4, 9);
    expect(r.unrealizedFxBase).toBeCloseTo(1000 * (1.4 - 1.1), 9);
    expect(r.unrealizedPriceBase! + r.unrealizedFxBase!).toBeCloseTo(r.unrealizedBase!, 9);
    expect(r.fxHistoryMissing).toBe(false);
    expect(v.totals.costBasis).toBeCloseTo(1100, 9);
    expect(v.totals.unrealizedFx).toBeCloseTo(300, 9);
    expect(v.missingHistoricalFx).toEqual([]);
  });

  it('keeps realized fixed in base: buy at 1.10, sell at 1.20', () => {
    const l = computeLedger(
      [
        buy(at('2024-01-02'), 'SAP', 10, 100, 0, eur),
        sell(at('2024-02-01'), 'SAP', 10, 110, 0, eur),
      ],
      { costMethod: 'fifo' },
    );
    const a = valuate(l, {}, now, 'USD', undefined, hist);
    // proceeds 1100 EUR * 1.20 - cost 1000 EUR * 1.10
    expect(a.totals.realized).toBeCloseTo(1320 - 1100, 9);
    // Later FX moves do not change it; the old behaviour (no lookup) is today's rate.
    const b = valuate(l, {}, (c) => (c === 'EUR' ? 2 : undefined), 'USD', undefined, hist);
    expect(b.totals.realized).toBeCloseTo(220, 9);
    expect(valuate(l, {}, now, 'USD').totals.realized).toBeCloseTo(100 * 1.4, 9);
  });

  it('needs no current rate for a closed currency when history is known', () => {
    const l = computeLedger(
      [
        buy(at('2024-01-02'), 'SAP', 10, 100, 0, eur),
        sell(at('2024-02-01'), 'SAP', 10, 110, 0, eur),
        mk('cashOut', at('2024-02-02'), { amount: 100, currency: 'EUR' }),
      ],
      { costMethod: 'fifo' },
    );
    const v = valuate(l, {}, () => undefined, 'USD', undefined, hist);
    expect(v.totals.realized).toBeCloseTo(220, 9);
    expect(v.missingFx).toEqual([]);
  });

  it('converts each average-cost layer at its own date, proportionally to what was sold', () => {
    const l = computeLedger(
      [
        buy(at('2024-01-02'), 'SAP', 10, 100, 0, eur), // 1000 EUR @1.10
        buy(at('2024-02-01'), 'SAP', 10, 120, 0, eur), // 1200 EUR @1.20
        sell(at('2024-03-01'), 'SAP', 10, 130, 0, eur), // avg 110: realized (130-110)*10 = 200 EUR
      ],
      { costMethod: 'average' },
    );
    const v = valuate(l, { SAP: 130 }, now, 'USD', undefined, hist);
    // cost removed: half of each layer = 500 @1.10 + 600 @1.20 = 1270; proceeds 1300 @1.30
    expect(v.totals.realized).toBeCloseTo(1300 * 1.3 - 1270, 9);
    // open: the other half of each layer
    expect(v.rows[0]!.costBasisBase).toBeCloseTo(1270, 9);
    expect(v.rows[0]!.costBasis).toBeCloseTo(1100, 9);
  });

  it('falls back to today rate and flags it when a date has no rate', () => {
    const l = computeLedger([buy(at('2023-12-01'), 'SAP', 10, 100, 0, eur)], {
      costMethod: 'fifo',
    });
    const v = valuate(l, { SAP: 100 }, now, 'USD', undefined, hist);
    const r = v.rows[0]!;
    expect(r.costBasisBase).toBeCloseTo(1400, 9);
    expect(r.unrealizedFxBase).toBeCloseTo(0, 9);
    expect(r.fxHistoryMissing).toBe(true);
    expect(v.missingHistoricalFx).toEqual(['EUR']);
    expect(v.missingFx).toEqual([]);
  });

  it('is unchanged without a lookup (FX effect zero, today rate everywhere)', () => {
    const l = computeLedger([buy(at('2024-01-02'), 'SAP', 10, 100, 0, eur)], {
      costMethod: 'fifo',
    });
    const v = valuate(l, { SAP: 110 }, now, 'USD');
    expect(v.rows[0]!.costBasisBase).toBeCloseTo(1400, 9);
    expect(v.rows[0]!.unrealizedBase).toBeCloseTo(140, 9);
    expect(v.totals.unrealizedFx).toBe(0);
    expect(v.missingHistoricalFx).toEqual([]);
  });

  it('converts dividends, interest and account fees at their own date', () => {
    const l = computeLedger(
      [
        buy(at('2024-01-02'), 'SAP', 10, 100, 0, eur),
        mk('dividend', at('2024-02-01'), { symbol: 'SAP', amount: 50, fee: 10, currency: 'EUR' }),
        mk('interest', at('2024-03-01'), { amount: 10, currency: 'EUR' }),
        mk('fee', at('2024-01-02'), { amount: 5, currency: 'EUR' }),
      ],
      { costMethod: 'fifo' },
    );
    const v = valuate(l, { SAP: 100 }, now, 'USD', undefined, hist);
    expect(v.totals.dividends).toBeCloseTo(40 * 1.2, 9);
    expect(v.totals.interest).toBeCloseTo(10 * 1.3, 9);
    expect(v.totals.fees).toBeCloseTo(5 * 1.1, 9);
    expect(v.totals.withholding).toBeCloseTo(10 * 1.2, 9);
  });

  it('converts foreign dividends and fees into the row currency at their date', () => {
    // GBP-quoted line paying a EUR dividend and charged a EUR fee; base USD.
    const gbp = { currency: 'GBP' };
    const h = historicalFxFromSeries({
      GBP: [{ t: day('2024-01-01'), c: 1.25 }],
      EUR: [
        { t: day('2024-01-01'), c: 1.0 },
        { t: day('2024-02-01'), c: 1.5 },
      ],
    });
    const l = computeLedger(
      [
        buy(at('2024-01-02'), 'VOD', 10, 10, 0, gbp),
        mk('dividend', at('2024-02-01'), { symbol: 'VOD', amount: 30, currency: 'EUR' }),
        mk('fee', at('2024-02-01'), { symbol: 'VOD', amount: 3, currency: 'EUR' }),
      ],
      { costMethod: 'fifo' },
    );
    const v = valuate(l, { VOD: 10 }, (c) => ({ GBP: 1.3, EUR: 1.1 })[c], 'USD', undefined, h);
    const row = v.rows[0]!;
    // 30 EUR * 1.5 USD/EUR / 1.25 USD/GBP at the payment date (today's rates would give 25.38)
    expect(row.dividends).toBeCloseTo(36, 9);
    expect(row.fees).toBeCloseTo(3.6, 9);
    expect(
      valuate(l, { VOD: 10 }, (c) => ({ GBP: 1.3, EUR: 1.1 })[c], 'USD').rows[0]!.dividends,
    ).toBeCloseTo((30 * 1.1) / 1.3, 9);
  });
});

describe('ledger realizations and cost layers', () => {
  const txs = () => [
    buy(at('2024-01-02'), 'A', 10, 100, 2),
    buy(at('2024-01-03'), 'A', 10, 120, 2),
    sell(at('2024-01-04'), 'A', 6, 130, 3),
    sell(at('2024-01-05'), 'A', 20, 90, 4), // oversell, clamped to 14
  ];
  for (const costMethod of ['fifo', 'average'] as const) {
    it(`reconciles with realized P&L and cost basis (${costMethod})`, () => {
      const l = computeLedger(txs(), { costMethod });
      const pnl = l.realizations.reduce(
        (n, r) => n + r.proceeds - r.slices.reduce((c, s) => c + s.cost, 0),
        0,
      );
      expect(pnl).toBeCloseTo(l.totals.USD!.realized, 9);
      for (const r of l.realizations) {
        expect(r.slices.reduce((q, s) => q + s.quantity, 0)).toBeCloseTo(r.quantity, 9);
      }
      for (const p of l.positions) {
        expect(p.costLayers.reduce((c, s) => c + s.cost, 0)).toBeCloseTo(p.costBasis, 9);
      }
    });
  }
});
