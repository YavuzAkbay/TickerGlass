import type { CashRow, ValuationRow } from '@tickerglass/portfolio';
import { describe, expect, it } from 'vitest';
import {
  allocate,
  CASH,
  collapseTop,
  concentrationWarnings,
  listingCountry,
  OTHER,
  UNCLASSIFIED,
  type Classify,
} from './allocation';

const row = (symbol: string, value: number | null, over: Partial<ValuationRow> = {}) =>
  ({
    symbol,
    currency: 'USD',
    marketValueBase: value,
    priceMissing: false,
    fxMissing: false,
    ...over,
  }) as ValuationRow;
const cashRow = (currency: string, valueBase: number | null, fxMissing = false): CashRow => ({
  currency,
  amount: valueBase ?? 0,
  fxRate: 1,
  valueBase,
  fxMissing,
});

const info: Record<string, ReturnType<Classify>> = {
  AAPL: {
    sector: 'Technology',
    industry: 'Consumer Electronics',
    assetClass: 'stock',
    type: 'EQUITY',
  },
  MSFT: { sector: 'Technology', industry: 'Software', assetClass: 'stock', type: 'EQUITY' },
  XOM: { sector: 'Energy', industry: 'Oil', assetClass: 'stock', type: 'EQUITY' },
  'SAP.DE': { type: 'EQUITY' },
  SPY: { assetClass: 'etf', type: 'ETF' },
};
const classify: Classify = (s) => info[s];

const rows = [row('AAPL', 300), row('MSFT', 200), row('XOM', 100), row('SPY', 100)];
const sum = (xs: { weight: number }[]) => xs.reduce((a, s) => a + s.weight, 0);

describe('allocate', () => {
  it('groups by holding, sorted by value, weights sum to 1', () => {
    const a = allocate(rows, [], classify, 'holding', { includeCash: false });
    expect(a.slices.map((s) => s.key)).toEqual(['AAPL', 'MSFT', 'SPY', 'XOM']);
    expect(a.total).toBe(700);
    expect(sum(a.slices)).toBeCloseTo(1, 10);
    expect(a.slices[0]?.weight).toBeCloseTo(300 / 700);
  });

  it('groups by sector and keeps unknowns as Unclassified', () => {
    const a = allocate(rows, [], classify, 'sector', { includeCash: false });
    expect(a.slices.map((s) => [s.key, s.value])).toEqual([
      ['Technology', 500],
      ['Energy', 100],
      [UNCLASSIFIED, 100],
    ]);
    expect(a.slices[0]?.symbols).toEqual(['AAPL', 'MSFT']);
    expect(a.slices.find((s) => s.key === UNCLASSIFIED)?.label).toBe('Unclassified');
  });

  it('groups by industry, asset class, currency and listing country', () => {
    const all = [...rows, row('SAP.DE', 100, { currency: 'EUR' })];
    expect(allocate(all, [], classify, 'industry', { includeCash: false }).slices).toHaveLength(4);
    const cls = allocate(all, [], classify, 'assetClass', { includeCash: false });
    expect(cls.slices.find((s) => s.key === 'stock')?.value).toBe(600);
    const ccy = allocate(all, [], classify, 'currency', { includeCash: false });
    expect(ccy.slices.map((s) => s.key)).toEqual(['USD', 'EUR']);
    const ctry = allocate(all, [], classify, 'country', { includeCash: false });
    expect(ctry.slices.map((s) => s.key)).toEqual(['US', 'DE']);
  });

  it('adds cash only when asked, as Cash or by currency', () => {
    const cash = [cashRow('USD', 100), cashRow('EUR', 100)];
    const off = allocate(rows, cash, classify, 'sector', { includeCash: false });
    expect(off.slices.some((s) => s.key === CASH)).toBe(false);
    const on = allocate(rows, cash, classify, 'sector', { includeCash: true });
    expect(on.total).toBe(900);
    expect(on.slices.find((s) => s.key === CASH)?.value).toBe(200);
    expect(sum(on.slices)).toBeCloseTo(1, 10);
    const ccy = allocate(rows, cash, classify, 'currency', { includeCash: true });
    expect(ccy.slices.find((s) => s.key === 'USD')?.value).toBe(800);
    expect(ccy.slices.find((s) => s.key === 'EUR')?.value).toBe(100);
  });

  it('leaves out rows without a price or FX rate and counts them', () => {
    const a = allocate(
      [
        row('AAPL', 100),
        row('MSFT', null, { priceMissing: true }),
        row('XOM', 50, { fxMissing: true }),
      ],
      [cashRow('JPY', null, true)],
      classify,
      'holding',
      { includeCash: true },
    );
    expect(a.excluded).toBe(3);
    expect(a.slices).toHaveLength(1);
    expect(a.slices[0]?.weight).toBe(1);
  });

  it('does not count cash rows when cash is off', () => {
    const a = allocate([], [cashRow('JPY', null, true)], classify, 'holding', {
      includeCash: false,
    });
    expect(a.excluded).toBe(0);
  });

  it('nets cash into one slice; a negative balance reduces it', () => {
    const a = allocate(rows, [cashRow('USD', 300), cashRow('EUR', -100)], classify, 'sector', {
      includeCash: true,
    });
    expect(a.slices.find((s) => s.key === CASH)?.value).toBe(200);
    expect(a.negativeCash).toBe(0);
    expect(sum(a.slices)).toBeCloseTo(1, 10);
  });

  it('omits and counts overdrawn cash', () => {
    const a = allocate(rows, [cashRow('USD', 100), cashRow('EUR', -300)], classify, 'sector', {
      includeCash: true,
    });
    expect(a.slices.some((s) => s.key === CASH)).toBe(false);
    expect(a.negativeCash).toBe(1);
    expect(a.total).toBe(700);
    expect(sum(a.slices)).toBeCloseTo(1, 10);
  });

  it('nets cash per currency when grouping by currency', () => {
    const a = allocate(rows, [cashRow('USD', 100), cashRow('EUR', -50)], classify, 'currency', {
      includeCash: true,
    });
    expect(a.slices.find((s) => s.key === 'USD')?.value).toBe(800);
    expect(a.slices.some((s) => s.key === 'EUR')).toBe(false);
    expect(a.negativeCash).toBe(1);
  });

  it('leaves short positions out and counts them; weights use the shown slices', () => {
    const a = allocate([row('AAPL', 100), row('MSFT', -500)], [], classify, 'holding', {
      includeCash: false,
    });
    expect(a.shorts).toBe(1);
    expect(a.slices.map((s) => s.key)).toEqual(['AAPL']);
    expect(a.slices[0]?.weight).toBe(1);
  });

  it('is empty without positions', () => {
    const a = allocate([], [], classify, 'holding', { includeCash: true });
    expect(a).toEqual({ slices: [], total: 0, excluded: 0, shorts: 0, negativeCash: 0 });
  });
});

describe('collapseTop', () => {
  const many = allocate(
    Array.from({ length: 12 }, (_, i) => row(`S${i}`, 100 - i)),
    [],
    classify,
    'holding',
    { includeCash: false },
  ).slices;

  it('folds the tail into Other and keeps the weights summing to 1', () => {
    const c = collapseTop(many, 8);
    expect(c).toHaveLength(9);
    const other = c[8];
    expect(other?.key).toBe(OTHER);
    expect(other?.symbols).toHaveLength(4);
    expect(sum(c)).toBeCloseTo(1, 10);
  });

  it('leaves short lists alone', () => {
    expect(collapseTop(many.slice(0, 8), 8)).toHaveLength(8);
    expect(collapseTop(many.slice(0, 3), 8)).toEqual(many.slice(0, 3));
  });

  it('never folds a lone slice into Other (9 slices stay as they are)', () => {
    const nine = collapseTop(many.slice(0, 9), 8);
    expect(nine).toHaveLength(9);
    expect(nine.some((s) => s.key === OTHER)).toBe(false);
  });

  it('folds from 10 slices on', () => {
    const ten = collapseTop(many.slice(0, 10), 8);
    expect(ten).toHaveLength(9);
    expect(ten[8]?.key).toBe(OTHER);
    expect(ten[8]?.symbols).toHaveLength(2);
  });
});

describe('listingCountry', () => {
  it.each([
    ['AAPL', 'EQUITY', 'US'],
    ['VOD.L', 'EQUITY', 'GB'],
    ['SAP.DE', 'EQUITY', 'DE'],
    ['BMW.F', 'EQUITY', 'DE'],
    ['MC.PA', 'EQUITY', 'FR'],
    ['ASML.AS', 'EQUITY', 'NL'],
    ['ENI.MI', 'EQUITY', 'IT'],
    ['SAN.MC', 'EQUITY', 'ES'],
    ['NESN.SW', 'EQUITY', 'CH'],
    ['RY.TO', 'EQUITY', 'CA'],
    ['ABC.V', 'EQUITY', 'CA'],
    ['BHP.AX', 'EQUITY', 'AU'],
    ['0700.HK', 'EQUITY', 'HK'],
    ['7203.T', 'EQUITY', 'JP'],
    ['285A.T', 'EQUITY', 'JP'],
    ['005930.KS', 'EQUITY', 'KR'],
    ['RELIANCE.NS', 'EQUITY', 'IN'],
    ['600519.SS', 'EQUITY', 'CN'],
    ['THYAO.IS', 'EQUITY', 'TR'],
    ['VOLV-B.ST', 'EQUITY', 'SE'],
    ['EQNR.OL', 'EQUITY', 'NO'],
    ['PETR4.SA', 'EQUITY', 'BR'],
    ['SPY', 'ETF', 'US'],
    ['BRK.B', 'EQUITY', 'US'],
    ['BF.A', 'EQUITY', 'US'],
    ['ABC.T', 'EQUITY', 'US'],
    ['BTC-USD', undefined, 'crypto'],
    ['XYZ', 'CRYPTOCURRENCY', 'crypto'],
    ['EURUSD=X', undefined, 'other'],
    ['GC=F', undefined, 'other'],
    ['^GSPC', undefined, 'other'],
    ['XYZ', 'FUTURE', 'other'],
    ['FOO.ZZZ', 'EQUITY', null],
    ['AAPL', undefined, null],
    ['AAPL', null, null],
    ['AAPL', '', null],
    ['VOD.L', undefined, null],
    ['AAPL', 'WEIRD', null],
  ])('%s (%s) -> %s', (sym, type, want) => {
    expect(listingCountry(sym, type)).toBe(want);
  });

  it('is case-insensitive', () => {
    expect(listingCountry('vod.l', 'equity')).toBe('GB');
  });
});

describe('concentrationWarnings', () => {
  const lim = { holdingPct: 20, sectorPct: 40 };

  it('flags holdings and sectors above their thresholds', () => {
    const w = concentrationWarnings(rows, [], classify, lim);
    expect(w.filter((x) => x.kind === 'holding').map((x) => x.key)).toEqual(['AAPL', 'MSFT']);
    expect(w.filter((x) => x.kind === 'sector').map((x) => x.key)).toEqual(['Technology']);
  });

  it('is strict at the threshold', () => {
    const r = [row('AAPL', 20), row('XOM', 80)];
    const w = concentrationWarnings(r, [], classify, { holdingPct: 20, sectorPct: 100 });
    expect(w.map((x) => x.key)).toEqual(['XOM']);
    const w2 = concentrationWarnings(r, [], classify, { holdingPct: 80, sectorPct: 100 });
    expect(w2).toEqual([]);
  });

  it('counts cash in the denominator but never warns on cash or Unclassified', () => {
    const r = [row('SPY', 100)];
    expect(concentrationWarnings(r, [cashRow('USD', 900)], classify, lim)).toEqual([]);
    const w = concentrationWarnings(r, [], classify, lim);
    expect(w.map((x) => x.kind)).toEqual(['holding']);
  });

  it('uses the shown positive value as the denominator (shorts and overdrawn cash left out)', () => {
    const r = [row('AAPL', 50), row('XOM', 50), row('MSFT', -900)];
    const w = concentrationWarnings(r, [cashRow('USD', -10)], classify, lim);
    expect(w.filter((x) => x.kind === 'holding').map((x) => x.key)).toEqual(['AAPL', 'XOM']);
    expect(w.find((x) => x.key === 'AAPL')?.weight).toBeCloseTo(0.5, 10);
  });

  it('ignores rows without a price and a zero threshold', () => {
    expect(
      concentrationWarnings([row('AAPL', null, { priceMissing: true })], [], classify, lim),
    ).toEqual([]);
    expect(concentrationWarnings(rows, [], classify, { holdingPct: 0, sectorPct: 0 })).toEqual([]);
  });
});
