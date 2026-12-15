/** Pure helpers between the API rows and `@tickerglass/portfolio` (no DOM, no store). */
import {
  cashEffect,
  type Ledger,
  type Tx,
  type TxKind,
  type ValuationRow,
} from '@tickerglass/portfolio';
import type { Transaction } from '../api/portfolio';

/** API transaction -> ledger input (drops the server fields the package does not know). */
export function toTx(t: Transaction): Tx {
  return {
    id: t.id,
    kind: t.kind,
    time: t.time,
    symbol: t.symbol,
    quantity: t.quantity,
    price: t.price,
    amount: t.amount,
    fee: t.fee,
    currency: t.currency,
  };
}

export const toTxs = (rows: readonly Transaction[]): Tx[] => rows.map(toTx);

/** Rows newest first (the reverse of the API order: time, then seq), as Activity lists them. */
export function newestFirst(rows: readonly Transaction[]): Transaction[] {
  return [...rows].sort((a, b) => {
    const d = Date.parse(b.time) - Date.parse(a.time);
    return d !== 0 && !Number.isNaN(d) ? d : b.seq - a.seq;
  });
}

/** Distinct symbols (upper-case) traded in `rows`, in order of first appearance. */
export function tradedSymbols(rows: readonly Pick<Transaction, 'symbol'>[]): string[] {
  const seen = new Set<string>();
  for (const r of rows) if (r.symbol) seen.add(r.symbol.toUpperCase());
  return [...seen];
}

/** Distinct currencies of `rows` other than `base`, sorted. */
export function foreignCurrencies(
  rows: readonly Pick<Transaction, 'currency'>[],
  base: string,
): string[] {
  const seen = new Set<string>();
  for (const r of rows) if (r.currency && r.currency !== base) seen.add(r.currency);
  return [...seen].sort();
}

/** Yahoo style quote symbol for `ccy` priced in `base` ("EUR" in "USD" -> "EURUSD=X"). */
export const fxSymbol = (ccy: string, base: string): string => `${ccy}${base}=X`;

export interface ImportBatchInfo {
  batch: string;
  /** `import:<broker>`. */
  source: string;
  count: number;
  /** Newest `createdAt` of its rows (ISO). */
  createdAt: string;
}

/** Import batches present in `rows` (derived, so Undo survives reloads), newest first. */
export function importBatches(rows: readonly Transaction[]): ImportBatchInfo[] {
  const by = new Map<string, ImportBatchInfo>();
  for (const r of rows) {
    if (!r.importBatch) continue;
    const cur = by.get(r.importBatch);
    if (!cur) {
      by.set(r.importBatch, {
        batch: r.importBatch,
        source: r.source,
        count: 1,
        createdAt: r.createdAt,
      });
    } else {
      cur.count++;
      if (r.createdAt > cur.createdAt) cur.createdAt = r.createdAt;
    }
  }
  return [...by.values()].sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
}

export interface ActivityFilter {
  /** Case-insensitive substring of the symbol; '' = all. */
  symbol: string;
  /** Kinds to show; empty = all. */
  kinds: readonly string[];
}

export function filterActivity(
  rows: readonly Transaction[],
  filter: ActivityFilter,
): Transaction[] {
  const sym = filter.symbol.trim().toUpperCase();
  return rows.filter(
    (r) =>
      (!filter.kinds.length || filter.kinds.includes(r.kind)) &&
      (!sym || (r.symbol ?? '').toUpperCase().includes(sym)),
  );
}

/** Activity filter chips: each toggles a group of kinds. */
export const KIND_GROUPS = [
  { id: 'buy', label: 'Buys', kinds: ['buy'] },
  { id: 'sell', label: 'Sells', kinds: ['sell'] },
  { id: 'income', label: 'Income', kinds: ['dividend', 'interest'] },
  { id: 'cash', label: 'Cash', kinds: ['cashIn', 'cashOut'] },
  { id: 'other', label: 'Other', kinds: ['fee', 'split'] },
] as const satisfies readonly { id: string; label: string; kinds: readonly TxKind[] }[];

export interface MonthGroup {
  /** `YYYY-MM` in local time. */
  key: string;
  rows: Transaction[];
  /** Net cash effect per currency (deposits, sells and income positive). */
  net: Record<string, number>;
}

/** Consecutive rows of the same local month (keeps the input order, e.g. newest first). */
export function groupByMonth(rows: readonly Transaction[]): MonthGroup[] {
  const out: MonthGroup[] = [];
  for (const r of rows) {
    const d = new Date(r.time);
    const key = Number.isNaN(d.getTime())
      ? '—'
      : `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
    let g = out[out.length - 1];
    if (!g || g.key !== key) {
      g = { key, rows: [], net: {} };
      out.push(g);
    }
    g.rows.push(r);
    const c = cashEffect(toTx(r));
    if (c !== 0) g.net[r.currency] = (g.net[r.currency] ?? 0) + c;
  }
  return out;
}

export type HoldingsSort = 'value' | 'day' | 'pnl' | 'name';
export const HOLDINGS_SORTS: readonly HoldingsSort[] = ['value', 'day', 'pnl', 'name'];

/** Positions in display order; unknown values (no live price) sink to the bottom. */
export function sortHoldings(rows: readonly ValuationRow[], by: HoldingsSort): ValuationRow[] {
  const key = (r: ValuationRow): number | null =>
    by === 'value' ? r.marketValueBase : by === 'day' ? r.dayChangePct : r.unrealizedPct;
  return [...rows].sort((a, b) => {
    if (by === 'name') return a.symbol.localeCompare(b.symbol);
    const x = key(a);
    const y = key(b);
    if (x === null || y === null) return x === null ? (y === null ? 0 : 1) : -1;
    return y - x || a.symbol.localeCompare(b.symbol);
  });
}

export interface ClosedPosition {
  symbol: string;
  currency: string;
  /** Realized P&L (display cost method), position currency. */
  realized: number;
  dividends: number;
  /** Time of the last sell, ISO; null when the position never had a sell (e.g. only a split). */
  closedAt: string | null;
}

/** Symbols traded and now fully sold, most recently closed first. */
export function closedPositions(ledger: Ledger): ClosedPosition[] {
  const lastSell = new Map<string, string>();
  for (const r of ledger.realizations) {
    const k = `${r.symbol}|${r.currency}`;
    const prev = lastSell.get(k);
    if (!prev || Date.parse(r.time) > Date.parse(prev)) lastSell.set(k, r.time);
  }
  return ledger.positions
    .filter((p) => Math.abs(p.quantity) < 1e-9)
    .map((p) => ({
      symbol: p.symbol,
      currency: p.currency,
      realized: p.realized,
      dividends: p.dividends,
      closedAt: lastSell.get(`${p.symbol}|${p.currency}`) ?? null,
    }))
    .sort(
      (a, b) =>
        (b.closedAt ? Date.parse(b.closedAt) : 0) - (a.closedAt ? Date.parse(a.closedAt) : 0),
    );
}
