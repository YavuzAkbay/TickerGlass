import { describe, expect, it } from 'vitest';
import { linesOf } from '../ai/fundamentals';
import type { Fundamentals } from '../api/types';
import { fundamentalsOf } from '../indicators/fundamentals';
import {
  barsNeeded,
  closesToColumns,
  currentMultiples,
  fmtMetric,
  spreadOf,
  verdictOf,
  valuationByPeriod,
} from './valuation';

const D = (iso: string) => Date.parse(iso) / 1000;

const annual: Fundamentals = {
  info: { marketCap: 1200, trailingPE: 24 },
  financials: {
    income: {
      periods: ['2024-12-31', '2023-12-31'],
      rows: {
        'Total Revenue': [500, 400],
        'Net Income': [50, 40],
        'Diluted EPS': [5, 4],
        'Diluted Average Shares': [10, 10],
        EBITDA: [100, 0],
      },
    },
    balance: {
      periods: ['2024-12-31', '2023-12-31'],
      rows: {
        'Stockholders Equity': [250, 200],
        'Total Debt': [100, 100],
        'Cash And Cash Equivalents': [50, 50],
      },
    },
    cashflow: {
      periods: ['2024-12-31', '2023-12-31'],
      rows: { 'Operating Cash Flow': [80, 60], 'Capital Expenditure': [-30, -20] },
    },
  },
};

const lines = linesOf(fundamentalsOf(annual)!, 'Annual')!;
// Daily closes: 80 on 2023-12-29, 100 on 2024-12-31, 110 on 2025-06-30.
const bars = closesToColumns([
  { t: D('2023-12-29'), c: 80 },
  { t: D('2024-12-31'), c: 100 },
  { t: D('2025-06-30'), c: 110 },
]);

describe('valuationByPeriod', () => {
  it('falls back to the balance sheet share count when per-share lines are missing', () => {
    const f = structuredClone(annual);
    const fin = f.financials!;
    delete fin.income!.rows['Diluted EPS'];
    delete fin.income!.rows['Diluted Average Shares'];
    fin.balance!.rows['Ordinary Shares Number'] = [10, 10];
    const y24 = valuationByPeriod(linesOf(fundamentalsOf(f)!, 'Annual')!, bars, 5)[1]!;
    expect(y24.values.pe).toBe(20);
    expect(y24.values.ps).toBe(2);
  });

  it('prices each fiscal year at its end and derives the five multiples', () => {
    const rows = valuationByPeriod(lines, bars, 5);
    expect(rows.map((r) => r.t)).toEqual([D('2023-12-31'), D('2024-12-31')]);
    const y24 = rows[1]!;
    expect(y24.price).toBe(100);
    expect(y24.values.pe).toBeCloseTo(20); // 100 / 5
    expect(y24.values.ps).toBeCloseTo(2); // 1000 / 500
    expect(y24.values.pb).toBeCloseTo(4); // 1000 / 250
    expect(y24.values.evEbitda).toBeCloseTo(10.5); // (1000 + 100 - 50) / 100
    expect(y24.values.fcfYield).toBeCloseTo(5); // (80 - 30) / 1000
    const y23 = rows[0]!;
    expect(y23.price).toBe(80);
    expect(y23.values.pe).toBeCloseTo(20);
  });

  it('leaves a multiple empty when its denominator is not positive', () => {
    expect(valuationByPeriod(lines, bars, 5)[0]!.values.evEbitda).toBeNull(); // EBITDA 0
  });

  it('keeps only the last periods asked for', () => {
    expect(valuationByPeriod(lines, bars, 1).map((r) => r.t)).toEqual([D('2024-12-31')]);
  });

  it('has null multiples where the bars do not reach the period', () => {
    const rows = valuationByPeriod(lines, closesToColumns([{ t: D('2024-06-03'), c: 90 }]), 5);
    expect(rows[1]!.price).toBeNull();
    expect(rows[1]!.values.pe).toBeNull();
  });
});

describe('currentMultiples', () => {
  it('uses the provider market cap and trailing P/E, the latest year, and the last price', () => {
    const m = currentMultiples(null, lines, annual.info, 110)!;
    expect(m.pe).toBe(24);
    expect(m.ps).toBeCloseTo(2.4); // 1200 / 500
    expect(m.pb).toBeCloseTo(4.8);
    expect(m.evEbitda).toBeCloseTo(12.5); // (1200 + 50) / 100
    expect(m.fcfYield).toBeCloseTo((50 / 1200) * 100);
  });

  it('falls back to price x shares and price / EPS without provider figures', () => {
    const m = currentMultiples(null, lines, {}, 110)!;
    expect(m.pe).toBeCloseTo(22);
    expect(m.ps).toBeCloseTo(2.2); // 1100 / 500
  });

  it('is null without statements', () => {
    expect(currentMultiples(null, null, {}, 100)).toBeNull();
  });
});

describe('spreadOf', () => {
  it('gives min, median and max of the finite values', () => {
    expect(spreadOf([10, null, 30, 20, 40])).toEqual({ min: 10, median: 25, max: 40, n: 4 });
    expect(spreadOf([5, 1, 3])).toEqual({ min: 1, median: 3, max: 5, n: 3 });
  });

  it('is null when nothing is finite', () => {
    expect(spreadOf([null, NaN])).toBeNull();
    expect(spreadOf([])).toBeNull();
  });
});

describe('barsNeeded / fmtMetric', () => {
  it('scales calendar days to trading-day bars within bounds', () => {
    const now = D('2026-12-01');
    expect(barsNeeded(D('2025-12-01'), now)).toBeGreaterThanOrEqual(300);
    expect(barsNeeded(D('2025-12-01'), now)).toBeLessThanOrEqual(300);
    expect(barsNeeded(now, now)).toBe(100);
    expect(barsNeeded(D('1980-01-01'), now)).toBe(6000);
  });

  it('formats multiples and the yield', () => {
    expect(fmtMetric('pe', 28.44)).toBe('28.4x');
    expect(fmtMetric('pe', 143.2)).toBe('143x');
    expect(fmtMetric('fcfYield', 3.21)).toBe('3.2%');
    expect(fmtMetric('pb', null)).toBe('—');
  });
});

describe('verdictOf', () => {
  const spread = { min: 10, median: 20, max: 30, n: 3 };

  it('compares with the median, a yield the other way round', () => {
    expect(verdictOf('pe', 25, spread)).toBe('dearer');
    expect(verdictOf('pe', 15, spread)).toBe('cheaper');
    expect(verdictOf('fcfYield', 25, spread)).toBe('cheaper');
  });

  it('says nothing without three periods or a value', () => {
    expect(verdictOf('pe', 25, { ...spread, n: 2 })).toBeNull();
    expect(verdictOf('pe', null, spread)).toBeNull();
    expect(verdictOf('pe', 20, spread)).toBeNull();
  });
});

describe('statements in another currency than the price', () => {
  const info = { ...annual.info, currency: 'GBp', financialCurrency: 'GBP' };

  it('compares neither price nor market cap with statement figures', () => {
    const rows = valuationByPeriod(lines, bars, 5, true);
    expect(rows.map((r) => r.price)).toEqual([80, 100]);
    for (const r of rows) expect(Object.values(r.values).every((v) => v === null)).toBe(true);
    expect(currentMultiples(null, lines, info, 110)).toEqual({
      pe: 24, // the provider's own
      ps: null,
      pb: null,
      evEbitda: null,
      fcfYield: null,
    });
    expect(currentMultiples(null, lines, { ...info, trailingPE: null }, 110)!.pe).toBeNull();
  });

  it('changes nothing when the two agree or one is missing', () => {
    for (const extra of [{ currency: 'USD', financialCurrency: 'USD' }, { currency: 'USD' }])
      expect(currentMultiples(null, lines, { ...annual.info, ...extra }, 110)!.ps).not.toBeNull();
  });
});
