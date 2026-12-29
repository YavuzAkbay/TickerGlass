import { describe, expect, it } from 'vitest';
import type { Fundamentals, FundamentalsStatement } from '../api/types';
import {
  fmtAmount,
  fmtPerShare,
  periodCounts,
  periodLabel,
  statementGrid,
  statementOf,
  statementTable,
  yoyChanges,
} from './statements';

const D = (iso: string) => Date.parse(iso) / 1000;

describe('fmtAmount', () => {
  it('compacts to three significant digits', () => {
    expect(fmtAmount(1_234_567_890)).toBe('1.23B');
    expect(fmtAmount(456_000_000)).toBe('456M');
    expect(fmtAmount(12_340_000)).toBe('12.3M');
    expect(fmtAmount(2_500)).toBe('2.50K');
    expect(fmtAmount(3.2e12)).toBe('3.20T');
    expect(fmtAmount(742)).toBe('742');
    expect(fmtAmount(0)).toBe('0');
  });

  it('rolls over to the next unit after rounding and signs negatives', () => {
    expect(fmtAmount(999_600_000)).toBe('1.00B');
    expect(fmtAmount(-1_500_000)).toBe('−1.50M');
    expect(fmtAmount(-0.2)).toBe('0');
  });

  it('shows an em dash for missing values', () => {
    expect(fmtAmount(null)).toBe('—');
    expect(fmtAmount(undefined)).toBe('—');
    expect(fmtAmount(NaN)).toBe('—');
  });
});

describe('fmtPerShare / periodLabel', () => {
  it('keeps cents', () => {
    expect(fmtPerShare(6.126)).toBe('6.13');
    expect(fmtPerShare(-0.42)).toBe('−0.42');
    expect(fmtPerShare(null)).toBe('—');
  });

  it('labels a period end with month and year (UTC)', () => {
    expect(periodLabel(D('2025-12-31'))).toBe('Dec 2025');
  });
});

describe('yoyChanges', () => {
  it('compares annual periods with the previous year', () => {
    const t = [D('2022-12-31'), D('2023-12-31'), D('2024-12-31')];
    const g = yoyChanges(t, [100, 120, 90]);
    expect(g[0]).toBeNull();
    expect(g[1]).toBeCloseTo(20);
    expect(g[2]).toBeCloseTo(-25);
  });

  it('compares a quarter with the same quarter a year earlier', () => {
    const t = [D('2023-09-30'), D('2023-12-31'), D('2024-03-31'), D('2024-06-30'), D('2024-09-30')];
    const g = yoyChanges(t, [100, 110, 120, 130, 150]);
    expect(g.slice(0, 4)).toEqual([null, null, null, null]);
    expect(g[4]).toBeCloseTo(50);
  });

  it('is null across a gap, a missing value or a zero base', () => {
    expect(yoyChanges([D('2020-12-31'), D('2024-12-31')], [1, 2])).toEqual([null, null]);
    expect(yoyChanges([D('2023-12-31'), D('2024-12-31')], [null, 2])).toEqual([null, null]);
    expect(yoyChanges([D('2023-12-31'), D('2024-12-31')], [0, 2])).toEqual([null, null]);
  });

  it('measures a change from a loss against its magnitude', () => {
    const g = yoyChanges([D('2023-12-31'), D('2024-12-31')], [-100, -50]);
    expect(g[1]).toBeCloseTo(50);
  });
});

// Provider order is not guaranteed: newest first here.
const income: FundamentalsStatement = {
  periods: ['2024-12-31', '2023-12-31', '2022-12-31'],
  rows: {
    'Total Revenue': [150, 100, 80],
    'Gross Profit': [60, 40, null],
    'Net Income': [30, 20, 10],
    'Diluted EPS': [3, 2, 1],
    'Tax Rate For Calcs': [0.2, 0.2, 0.2],
    'Basic EPS': [3.1, 2.1, 1.1],
  },
};

describe('statementTable', () => {
  it('lists the key lines found, newest period first, nulls kept', () => {
    const tb = statementTable(income, 'income', false)!;
    expect(tb.periods).toEqual([D('2024-12-31'), D('2023-12-31'), D('2022-12-31')]);
    expect(tb.rows.map((r) => r.id)).toEqual(['revenue', 'grossProfit', 'netIncome', 'dilutedEps']);
    expect(tb.rows[0]!.values).toEqual([150, 100, 80]);
    expect(tb.rows[1]!.values).toEqual([60, 40, null]);
    expect(tb.rows[3]!.perShare).toBe(true);
    expect(tb.total).toBe(3);
  });

  it('gives YoY to revenue and net income only', () => {
    const tb = statementTable(income, 'income', false)!;
    const byId = Object.fromEntries(tb.rows.map((r) => [r.id, r]));
    expect(byId.revenue!.yoy![2]).toBeNull();
    expect(byId.revenue!.yoy![1]).toBeCloseTo(25);
    expect(byId.netIncome!.yoy![0]).toBeCloseTo(50);
    expect(byId.grossProfit!.yoy).toBeUndefined();
  });

  it('adds every other provider row with showAll', () => {
    const tb = statementTable(income, 'income', true)!;
    expect(tb.rows.map((r) => r.id).slice(4)).toEqual(['Tax Rate For Calcs', 'Basic EPS']);
    expect(tb.rows.find((r) => r.id === 'Basic EPS')!.perShare).toBe(true);
  });

  it('shows only the last periods but computes YoY over all of them', () => {
    const tb = statementTable(income, 'income', false, 2)!;
    expect(tb.periods).toEqual([D('2024-12-31'), D('2023-12-31')]);
    expect(tb.rows[0]!.yoy![1]).toBeCloseTo(25);
    expect(tb.total).toBe(3);
  });

  it('derives free cash flow from operating cash flow and capex when not reported', () => {
    const cf: FundamentalsStatement = {
      periods: ['2024-12-31'],
      rows: { 'Operating Cash Flow': [100], 'Capital Expenditure': [-30] },
    };
    const tb = statementTable(cf, 'cashflow', false)!;
    expect(tb.rows.map((r) => r.id)).toEqual(['ocf', 'capex', 'fcf']);
    expect(tb.rows[2]!.values).toEqual([70]);
  });

  it('is null without a statement or periods', () => {
    expect(statementTable(undefined, 'income', false)).toBeNull();
    expect(statementTable({ periods: [], rows: {} }, 'income', false)).toBeNull();
  });
});

describe('statementOf / periodCounts', () => {
  const res: Fundamentals = {
    info: {},
    financials: {
      income,
      balance: { periods: ['2024-12-31', '2023-12-31'], rows: {} },
      quarterly: { income: { periods: ['2024-12-31'], rows: {} } },
    },
  };

  it('picks the basis', () => {
    expect(statementOf(res, 'income', 'annual')).toBe(income);
    expect(statementOf(res, 'income', 'quarterly')?.periods).toHaveLength(1);
    expect(statementOf(res, 'cashflow', 'annual')).toBeUndefined();
  });

  it('counts the deepest statement of each basis', () => {
    expect(periodCounts(res)).toEqual({ annual: 3, quarterly: 1 });
    expect(periodCounts({ info: {}, financials: {} })).toEqual({ annual: 0, quarterly: 0 });
  });
});

describe('statementGrid', () => {
  const res: Fundamentals = {
    info: {},
    financials: {
      income,
      // A few days off the income ends: the same periods.
      balance: { periods: ['2024-12-28', '2023-12-30'], rows: { 'Total Debt': [9, 8] } },
      cashflow: { periods: ['2024-12-31'], rows: { 'Operating Cash Flow': [5] } },
    },
  };

  it('aligns the three statements on shared columns, oldest first', () => {
    const g = statementGrid(res, 'annual', false)!;
    expect(g.periods).toEqual([D('2022-12-31'), D('2023-12-31'), D('2024-12-31')]);
    expect(g.groups.map((x) => x.kind)).toEqual(['income', 'cashflow', 'balance']);
    expect(g.groups[0]!.rows[0]!.values).toEqual([80, 100, 150]);
    expect(g.groups[1]!.rows[0]!.values).toEqual([null, null, 5]);
    expect(g.groups[2]!.rows[0]!.values).toEqual([null, 8, 9]);
  });

  it('gives every row its year-on-year change, also from periods not shown', () => {
    const g = statementGrid(res, 'annual', false, 2)!;
    expect(g.periods).toHaveLength(2);
    expect(g.groups[0]!.rows[0]!.yoy).toEqual([25, 50]);
    expect(g.groups[2]!.rows[0]!.yoy[1]).toBeCloseTo(12.5);
  });

  it('is null without any period', () => {
    expect(statementGrid(res, 'quarterly', false)).toBeNull();
  });
});
