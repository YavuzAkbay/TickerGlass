/** Pure helpers of the Fundamentals view's Statements tab: number format, line items, YoY. */
import { financialMath as fm } from '@tickerglass/indicators';
import type { Fundamentals, FundamentalsStatement } from '../api/types';
import { growth } from '../ai/fundamentals';
import type { MessageKey } from '../i18n';
import { isNum } from '../sidebar/format';
import type { Basis, StatementKind } from './prefs';

export const DASH = '—';
/** Periods shown as columns. */
export const PERIODS_SHOWN = 5;

const UNITS: [number, string][] = [
  [1e12, 'T'],
  [1e9, 'B'],
  [1e6, 'M'],
  [1e3, 'K'],
];

/** Three significant digits: 1.23 / 12.3 / 123. */
const digitsFor = (x: number): number => (x >= 100 ? 0 : x >= 10 ? 1 : 2);

/** 1234567890 -> "1.23B", 456000000 -> "456M", -2500 -> "−2.50K"; null and NaN -> an em dash. */
export function fmtAmount(v: number | null | undefined): string {
  if (!isNum(v)) return DASH;
  const a = Math.abs(v);
  let body = String(Math.round(a));
  for (let i = 0; i < UNITS.length; i++) {
    const [n, u] = UNITS[i]!;
    if (a < n) continue;
    let x = a / n;
    let unit = u;
    // Rounding can reach the next unit: 999.6M is 1.00B, not 1000M.
    const up = UNITS[i - 1];
    if (up && Number(x.toFixed(digitsFor(x))) >= up[0] / n) {
      x = a / up[0];
      unit = up[1];
    }
    body = `${x.toFixed(digitsFor(x))}${unit}`;
    break;
  }
  return `${v < 0 && body !== '0' ? '−' : ''}${body}`;
}

/** Per-share amounts keep cents: "6.13", "−0.42". */
export function fmtPerShare(v: number | null | undefined): string {
  if (!isNum(v)) return DASH;
  const s = Math.abs(v).toFixed(2);
  return `${v < 0 && Number(s) !== 0 ? '−' : ''}${s}`;
}

/** "Dec 2025" (UTC) for a period end in unix seconds. */
export function periodLabel(t: number): string {
  return new Date(t * 1000).toLocaleDateString('en-US', {
    month: 'short',
    year: 'numeric',
    timeZone: 'UTC',
  });
}

/** The statement of `kind` on the annual or quarterly basis, if the provider returned one. */
export function statementOf(
  res: Fundamentals,
  kind: StatementKind,
  basis: Basis,
): FundamentalsStatement | undefined {
  const f = res.financials;
  return (basis === 'quarterly' ? f?.quarterly?.[kind] : f?.[kind]) ?? undefined;
}

/** How many periods the provider returned per basis (the deepest of its three statements). */
export function periodCounts(res: Fundamentals): { annual: number; quarterly: number } {
  const count = (b: Basis) =>
    Math.max(
      0,
      ...(['income', 'balance', 'cashflow'] as const).map(
        (k) => statementOf(res, k, b)?.periods?.length ?? 0,
      ),
    );
  return { annual: count('annual'), quarterly: count('quarterly') };
}

interface LineDef {
  id: string;
  label: MessageKey;
  aliases: readonly string[];
  /** Per-share figure: kept to cents instead of compacted. */
  perShare?: boolean;
  /** Shows a year-over-year change under the value. */
  yoy?: boolean;
}

const A = fm.ROW;
/** The key line items of each statement, in display order. */
export const KEY_LINES: Record<StatementKind, readonly LineDef[]> = {
  income: [
    { id: 'revenue', label: 'fund.row.revenue', aliases: A.revenue, yoy: true },
    { id: 'grossProfit', label: 'fund.row.grossProfit', aliases: A.grossProfit },
    { id: 'operatingIncome', label: 'fund.row.operatingIncome', aliases: A.operatingIncome },
    { id: 'netIncome', label: 'fund.row.netIncome', aliases: A.netIncome, yoy: true },
    { id: 'dilutedEps', label: 'fund.row.dilutedEps', aliases: A.dilutedEps, perShare: true },
  ],
  balance: [
    { id: 'totalAssets', label: 'fund.row.totalAssets', aliases: A.totalAssets },
    {
      id: 'totalLiabilities',
      label: 'fund.row.totalLiabilities',
      aliases: ['Total Liabilities Net Minority Interest', 'Total Liabilities'],
    },
    { id: 'totalDebt', label: 'fund.row.totalDebt', aliases: A.totalDebt },
    { id: 'cash', label: 'fund.row.cash', aliases: A.cash },
    { id: 'equity', label: 'fund.row.equity', aliases: A.equity },
  ],
  cashflow: [
    { id: 'ocf', label: 'fund.row.ocf', aliases: A.ocf },
    { id: 'capex', label: 'fund.row.capex', aliases: A.capex },
    { id: 'fcf', label: 'fund.row.fcf', aliases: A.fcf },
  ],
};

export interface TableRow {
  /** Stable id: the key line's id, else the provider's row name. */
  id: string;
  /** Catalog key of a key line item; absent for provider rows, which show `name`. */
  label?: MessageKey;
  /** The provider's row name. */
  name: string;
  perShare: boolean;
  /** Per shown period; null where the provider has no figure. */
  values: (number | null)[];
  /** Year-over-year change in percent per shown period; null where unknown. */
  yoy?: (number | null)[];
}

export interface StatementTable {
  /** Shown period ends, unix seconds, oldest first. */
  periods: number[];
  rows: TableRow[];
  /** Periods the provider returned for this statement (the table shows the last few). */
  total: number;
}

const YEAR_S = 365.25 * 86_400;
const YEAR_TOLERANCE_S = 35 * 86_400;

/** Index of the period one year before `periods[i]` (within a few weeks), else -1. */
function yearAgo(periods: readonly number[], i: number): number {
  const target = periods[i]! - YEAR_S;
  for (let j = i - 1; j >= 0; j--) {
    if (Math.abs(periods[j]! - target) <= YEAR_TOLERANCE_S) return j;
    if (periods[j]! < target - YEAR_TOLERANCE_S) break;
  }
  return -1;
}

/** Year-over-year change in percent of each value; null without a year-earlier period. */
export function yoyChanges(
  periods: readonly number[],
  values: readonly (number | null)[],
): (number | null)[] {
  return periods.map((_, i) => {
    const j = yearAgo(periods, i);
    const now = values[i];
    const before = j < 0 ? null : values[j];
    if (!isNum(now) || !isNum(before)) return null;
    const g = growth(now, before);
    return Number.isFinite(g) ? g : null;
  });
}

/** First alias the provider returned with one value per period. */
function findRow(
  stmt: FundamentalsStatement,
  aliases: readonly string[],
): { name: string; values: (number | null)[] } | null {
  for (const name of aliases) {
    const row = stmt.rows[name];
    if (row && row.length === stmt.periods.length)
      return { name, values: row.map((v) => (isNum(v) ? v : null)) };
  }
  return null;
}

/**
 * The statement as a table: the key line items the provider has (plus every other row it
 * returned when `showAll`), the last `count` periods newest first, YoY computed on the full
 * history so the oldest shown column has it too. Null when the statement has no periods.
 */
export function statementTable(
  stmt: FundamentalsStatement | undefined,
  kind: StatementKind,
  showAll: boolean,
  count = PERIODS_SHOWN,
): StatementTable | null {
  if (!stmt?.periods?.length) return null;
  const order = stmt.periods
    .map((p, k) => [Date.parse(p) / 1000, k] as const)
    .filter(([t]) => Number.isFinite(t))
    .sort((a, b) => a[0] - b[0]);
  if (order.length === 0) return null;
  const times = order.map(([t]) => t);
  const sorted = (values: (number | null)[]) => order.map(([, k]) => values[k] ?? null);
  const from = Math.max(0, order.length - count);
  // Computed oldest first; shown newest first so the latest period needs no scrolling.
  const shown = <T>(xs: readonly T[]): T[] => xs.slice(from).reverse();

  const used = new Set<string>();
  const rows: TableRow[] = [];
  for (const def of KEY_LINES[kind]) {
    let found = findRow(stmt, def.aliases);
    // Free cash flow = operating cash flow + (negative) capital expenditure when not reported.
    if (!found && def.id === 'fcf') {
      const ocf = findRow(stmt, A.ocf);
      const capex = findRow(stmt, A.capex);
      if (ocf && capex)
        found = {
          name: A.fcf[0],
          values: ocf.values.map((v, k) =>
            isNum(v) && isNum(capex.values[k]) ? v + capex.values[k]! : null,
          ),
        };
    }
    if (!found) continue;
    used.add(found.name);
    const values = sorted(found.values);
    rows.push({
      id: def.id,
      label: def.label,
      name: found.name,
      perShare: def.perShare === true,
      values: shown(values),
      ...(def.yoy ? { yoy: shown(yoyChanges(times, values)) } : {}),
    });
  }
  if (showAll) {
    for (const [name, raw] of Object.entries(stmt.rows)) {
      if (used.has(name) || raw.length !== stmt.periods.length) continue;
      rows.push({
        id: name,
        name,
        perShare: /\bEPS\b|per share/i.test(name),
        values: shown(sorted(raw.map((v) => (isNum(v) ? v : null)))),
      });
    }
  }
  return { periods: shown(times), rows, total: order.length };
}

/** Statement groups in the order the one table lists them. */
export const GRID_KINDS = ['income', 'cashflow', 'balance'] as const;

export interface GridRow extends Omit<TableRow, 'yoy'> {
  /** Per column of the grid, oldest first. */
  yoy: (number | null)[];
}

export interface StatementGrid {
  /** Column period ends, unix seconds, oldest first. */
  periods: number[];
  groups: { kind: StatementKind; rows: GridRow[] }[];
}

const SAME_PERIOD_S = 35 * 86_400;

/**
 * The three statements on shared columns: the last `count` period ends of any of them, oldest
 * first. Ends a few days apart are one period. Year-on-year change is worked out on each
 * statement's whole history. Null when none has a period.
 */
export function statementGrid(
  res: Fundamentals,
  basis: Basis,
  showAll: boolean,
  count = PERIODS_SHOWN,
): StatementGrid | null {
  const tables = GRID_KINDS.flatMap((kind) => {
    const table = statementTable(statementOf(res, kind, basis), kind, showAll, Infinity);
    return table ? [{ kind, table, asc: [...table.periods].reverse() }] : [];
  });
  const periods: number[] = [];
  for (const t of tables.flatMap((x) => x.asc).sort((a, b) => a - b)) {
    const before = periods[periods.length - 1];
    if (before !== undefined && t - before <= SAME_PERIOD_S) periods[periods.length - 1] = t;
    else periods.push(t);
  }
  if (periods.length === 0) return null;
  const shown = periods.slice(-count);
  return {
    periods: shown,
    groups: tables.map(({ kind, table, asc }) => {
      const at = shown.map((p) => asc.findIndex((t) => Math.abs(t - p) <= SAME_PERIOD_S));
      const pick = (xs: readonly (number | null)[]) =>
        at.map((i) => (i < 0 ? null : (xs[i] ?? null)));
      return {
        kind,
        rows: table.rows.map(({ yoy: _, ...row }) => {
          const values = [...row.values].reverse();
          return { ...row, values: pick(values), yoy: pick(yoyChanges(asc, values)) };
        }),
      };
    }),
  };
}
