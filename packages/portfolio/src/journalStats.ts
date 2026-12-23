/**
 * Journal statistics: win rate, R multiples and discipline counters over the trades of a
 * portfolio, grouped by setup, tag, weekday, hold time and side. Pure, no DOM.
 *
 * A trade is one buy transaction with closed FIFO lots (`openTxId`). Only fully closed trades are
 * scored; partly closed and still open ones are counted. The ledger has no shorts, so a short
 * journal entry counts only with a manual R override (no P&L, no hold time).
 * Weekdays use the viewer's LOCAL calendar like the gains report.
 */
import { computeLedger, type ClosedLot } from './ledger';
import { rMultiple } from './r';
import type { Tx } from './types';

export type JournalScope = 'journaled' | 'all';
export type PlanState = 'planned' | 'filled' | 'cancelled';

/** The journal fields the statistics read (a subset of the web `JournalEntry`). */
export interface JournalEntryLike {
  id: string;
  transactionId: string | null;
  symbol: string | null;
  setup: string | null;
  tags: readonly string[];
  stop: number | null;
  rMultiple: number | null;
  status: PlanState | null;
  side: 'long' | 'short' | null;
  /** Tie-break when two entries link to one buy (older wins). */
  createdAt?: string;
}

export const NO_JOURNAL = '(no journal)';
export const NO_SETUP = '(no setup)';
export const SMALL_SAMPLE = 5;
/** A trade that lost more than this many R "lost more than planned". */
export const OVER_LOSS_R = -1.2;
const EPS = 1e-9;
const DAY_MS = 86_400_000;

export interface Trade {
  /** The opening buy's id (or `short:<entry id>`). */
  id: string;
  symbol: string;
  entryId: string | null;
  setup: string | null;
  tags: string[];
  side: 'long' | 'short';
  openTime: string | null;
  closeTime: string | null;
  quantity: number;
  openQty: number;
  /** Net of fees, position currency; null for shorts. */
  pnl: number | null;
  currency: string | null;
  r: number | null;
  holdDays: number | null;
}

export interface Extreme {
  symbol: string;
  value: number;
  kind: 'r' | 'pnl';
  currency: string | null;
}

export interface GroupStats {
  key: string;
  n: number;
  wins: number;
  /** 0..1 */
  winRate: number;
  /** Trades with an R value. */
  nR: number;
  /** Average R over trades with R (= expectancy in R). */
  avgR: number | null;
  avgWinR: number | null;
  avgLossR: number | null;
  /** Gross profit / gross loss; null without a loss (see `pfInfinite`). */
  profitFactor: number | null;
  /** Gains and no loss at all: the profit factor is unbounded. */
  pfInfinite: boolean;
  /** `pnl` when every trade has P&L in one currency, else `r`. */
  pfBasis: 'pnl' | 'r';
  /** Null when currencies are mixed or no trade has P&L. */
  totalPnl: number | null;
  /** Trades that have a P&L (R-only shorts have none). */
  pnlN: number;
  currency: string | null;
  mixedCurrency: boolean;
  avgHoldDays: number | null;
  best: Extreme | null;
  worst: Extreme | null;
  small: boolean;
}

export interface Discipline {
  entries: number;
  withStop: number;
  /** 0..1, 0 without entries. */
  stopRate: number;
  planned: number;
  filled: number;
  cancelled: number;
  overLoss: number;
  maxLossStreak: number;
  avgHoldWinners: number | null;
  avgHoldLosers: number | null;
}

export interface JournalStats {
  scope: JournalScope;
  /** Scored trades (fully closed). */
  trades: Trade[];
  counts: { closed: number; partial: number; open: number };
  overall: GroupStats;
  bySetup: GroupStats[];
  byTag: GroupStats[];
  byWeekday: GroupStats[];
  byHold: GroupStats[];
  bySide: GroupStats[];
  discipline: Discipline;
}

export const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'weekend'] as const;
export const HOLD_BUCKETS = ['≤ 1 d', '2–5 d', '6–20 d', '21–60 d', '> 60 d'] as const;

const finite = (v: number | null | undefined): v is number =>
  typeof v === 'number' && Number.isFinite(v);

export function weekdayKey(iso: string): (typeof WEEKDAYS)[number] | null {
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return null;
  const d = new Date(ms).getDay();
  return d === 0 || d === 6 ? 'weekend' : WEEKDAYS[d - 1]!;
}

export function holdBucket(days: number): (typeof HOLD_BUCKETS)[number] {
  return days <= 1
    ? HOLD_BUCKETS[0]
    : days <= 5
      ? HOLD_BUCKETS[1]
      : days <= 20
        ? HOLD_BUCKETS[2]
        : days <= 60
          ? HOLD_BUCKETS[3]
          : HOLD_BUCKETS[4];
}

const isWin = (t: Trade): boolean | null =>
  t.pnl !== null ? t.pnl > 0 : t.r !== null ? t.r > 0 : null;

const mean = (xs: number[]): number | null =>
  xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null;

function groupStats(key: string, trades: Trade[]): GroupStats {
  const n = trades.length;
  const wins = trades.filter((t) => isWin(t) === true).length;
  const rs = trades.map((t) => t.r).filter(finite);
  const pnlTrades = trades.filter((t) => t.pnl !== null && t.currency !== null);
  const currencies = new Set(pnlTrades.map((t) => t.currency));
  const mixedCurrency = currencies.size > 1;
  const currency = currencies.size === 1 ? ([...currencies][0] ?? null) : null;
  const allPnl = n > 0 && pnlTrades.length === n && !mixedCurrency;
  const totalPnl =
    !mixedCurrency && pnlTrades.length ? pnlTrades.reduce((a, t) => a + t.pnl!, 0) : null;
  const basis = allPnl ? trades.map((t) => t.pnl!) : rs;
  const gain = basis.filter((v) => v > 0).reduce((a, b) => a + b, 0);
  const loss = Math.abs(basis.filter((v) => v < 0).reduce((a, b) => a + b, 0));
  const holds = trades.map((t) => t.holdDays).filter(finite);
  const kind: 'r' | 'pnl' = allPnl ? 'pnl' : 'r';
  const ranked = trades
    .map((t) => ({ t, v: kind === 'pnl' ? t.pnl : t.r }))
    .filter((x): x is { t: Trade; v: number } => finite(x.v))
    .sort((a, b) => b.v - a.v);
  const ext = (x: { t: Trade; v: number } | undefined): Extreme | null =>
    x ? { symbol: x.t.symbol, value: x.v, kind, currency: x.t.currency } : null;
  return {
    key,
    n,
    wins,
    winRate: n ? wins / n : 0,
    nR: rs.length,
    avgR: mean(rs),
    avgWinR: mean(rs.filter((r) => r > 0)),
    avgLossR: mean(rs.filter((r) => r < 0)),
    profitFactor: loss > EPS ? gain / loss : null,
    pfInfinite: loss <= EPS && gain > EPS,
    pfBasis: allPnl ? 'pnl' : 'r',
    totalPnl,
    pnlN: pnlTrades.length,
    currency,
    mixedCurrency,
    avgHoldDays: mean(holds),
    best: ext(ranked[0]),
    worst: ext(ranked.length > 1 ? ranked[ranked.length - 1] : undefined),
    small: n < SMALL_SAMPLE,
  };
}

function groupBy(
  trades: Trade[],
  keys: (t: Trade) => string[],
  order?: readonly string[],
): GroupStats[] {
  const by = new Map<string, Trade[]>();
  for (const t of trades)
    for (const k of new Set(keys(t))) {
      const list = by.get(k);
      if (list) list.push(t);
      else by.set(k, [t]);
    }
  const rows = [...by].map(([k, ts]) => groupStats(k, ts));
  if (order) return order.flatMap((k) => rows.filter((r) => r.key === k));
  return rows.sort((a, b) => b.n - a.n || a.key.localeCompare(b.key));
}

function holdDaysOf(lots: ClosedLot[]): number | null {
  let q = 0;
  let w = 0;
  for (const l of lots) {
    const d = (Date.parse(l.closeTime) - Date.parse(l.openTime)) / DAY_MS;
    if (!Number.isFinite(d)) continue;
    q += l.quantity;
    w += l.quantity * Math.max(0, d);
  }
  return q > 0 ? w / q : null;
}

/** Statistics for the portfolio's transactions and journal entries. */
export function computeJournalStats(
  txs: Tx[],
  entries: readonly JournalEntryLike[],
  opts: { scope: JournalScope },
): JournalStats {
  // FIFO always: trade matching needs lots (under 'average' they are filled too, but open lots pool).
  const ledger = computeLedger(txs, { costMethod: 'fifo' });
  const openQty = new Map<string, number>();
  for (const p of ledger.positions)
    for (const l of p.openLots) openQty.set(l.txId, (openQty.get(l.txId) ?? 0) + l.quantity);

  const buyIds = new Set(txs.filter((t) => t.kind === 'buy').map((t) => t.id));
  const live = entries.filter((e) => e.status !== 'cancelled');
  // A planned short is a plan, not a result: it counts for discipline only.
  const shortEntries = live.filter(
    (e) => e.side === 'short' && e.status !== 'planned' && finite(e.rMultiple),
  );
  const shortIds = new Set(shortEntries.map((e) => e.id));
  // One buy, one entry: prefer a stop or R override, then the oldest, then the lowest id.
  const rank = (a: JournalEntryLike, b: JournalEntryLike): number => {
    const sa = finite(a.stop) || finite(a.rMultiple) ? 0 : 1;
    const sb = finite(b.stop) || finite(b.rMultiple) ? 0 : 1;
    return (
      sa - sb ||
      (Date.parse(a.createdAt ?? '') || Infinity) - (Date.parse(b.createdAt ?? '') || Infinity) ||
      (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
    );
  };
  const pickByTx = (list: readonly JournalEntryLike[]) => {
    const m = new Map<string, JournalEntryLike>();
    for (const e of list) {
      if (!e.transactionId || shortIds.has(e.id)) continue;
      const cur = m.get(e.transactionId);
      if (!cur || rank(e, cur) < 0) m.set(e.transactionId, e);
    }
    return m;
  };
  const byTx = pickByTx(live);
  const canon = pickByTx(entries);

  const lotsByTx = new Map<string, ClosedLot[]>();
  for (const l of ledger.closedLots) {
    const list = lotsByTx.get(l.openTxId);
    if (list) list.push(l);
    else lotsByTx.set(l.openTxId, [l]);
  }

  const trades: Trade[] = [];
  let partial = 0;
  for (const [txId, lots] of lotsByTx) {
    const entry = byTx.get(txId) ?? null;
    if (opts.scope === 'journaled' && !entry) continue;
    if ((openQty.get(txId) ?? 0) > EPS) {
      partial++;
      continue;
    }
    const first = lots[0]!;
    trades.push({
      id: txId,
      symbol: first.symbol,
      entryId: entry?.id ?? null,
      setup: entry ? (entry.setup ?? NO_SETUP) : NO_JOURNAL,
      tags: entry ? [...entry.tags] : [],
      side: 'long',
      openTime: first.openTime,
      closeTime: lots.reduce(
        (m, l) => (Date.parse(l.closeTime) > Date.parse(m) ? l.closeTime : m),
        first.closeTime,
      ),
      quantity: lots.reduce((a, l) => a + l.quantity, 0),
      openQty: 0,
      pnl: lots.reduce((a, l) => a + l.pnl, 0),
      currency: first.currency,
      r: entry ? rMultiple(entry.stop, entry.rMultiple, lots) : null,
      holdDays: holdDaysOf(lots),
    });
  }
  for (const e of shortEntries)
    trades.push({
      id: `short:${e.id}`,
      symbol: e.symbol ?? '—',
      entryId: e.id,
      setup: e.setup ?? NO_SETUP,
      tags: [...e.tags],
      side: 'short',
      openTime: null,
      closeTime: null,
      quantity: 0,
      openQty: 0,
      pnl: null,
      currency: null,
      r: e.rMultiple,
      holdDays: null,
    });

  let open = 0;
  for (const [txId, e] of byTx)
    if (e.status !== 'planned' && buyIds.has(txId) && !lotsByTx.has(txId)) open++;
  // One buy counts once in the discipline numbers, however many entries link to it.
  const counted = entries.filter(
    (e) => !e.transactionId || shortIds.has(e.id) || canon.get(e.transactionId) === e,
  );

  const lossOf = (t: Trade) => (t.pnl !== null ? t.pnl < 0 : t.r !== null && t.r < 0);
  const timed = trades
    .filter((t) => t.closeTime !== null)
    .sort((a, b) => Date.parse(a.closeTime!) - Date.parse(b.closeTime!));
  let streak = 0;
  let maxStreak = 0;
  for (const t of timed) {
    streak = lossOf(t) ? streak + 1 : 0;
    maxStreak = Math.max(maxStreak, streak);
  }
  const holdOf = (pick: (t: Trade) => boolean) =>
    mean(trades.filter((t) => pick(t) && t.holdDays !== null).map((t) => t.holdDays!));
  const planCount = (s: PlanState) => counted.filter((e) => e.status === s).length;

  return {
    scope: opts.scope,
    trades,
    counts: { closed: trades.length, partial, open },
    overall: groupStats('all', trades),
    bySetup: groupBy(trades, (t) => [t.setup ?? NO_SETUP]),
    byTag: groupBy(trades, (t) => t.tags),
    byWeekday: groupBy(
      trades,
      (t) => {
        const k = t.openTime ? weekdayKey(t.openTime) : null;
        return k ? [k] : [];
      },
      WEEKDAYS,
    ),
    byHold: groupBy(
      trades,
      (t) => (t.holdDays === null ? [] : [holdBucket(t.holdDays)]),
      HOLD_BUCKETS,
    ),
    bySide: groupBy(trades, (t) => [t.side]),
    discipline: {
      entries: counted.length,
      withStop: counted.filter((e) => finite(e.stop)).length,
      stopRate: counted.length ? counted.filter((e) => finite(e.stop)).length / counted.length : 0,
      planned: planCount('planned'),
      filled: planCount('filled'),
      cancelled: planCount('cancelled'),
      overLoss: trades.filter((t) => t.r !== null && t.r < OVER_LOSS_R).length,
      maxLossStreak: maxStreak,
      avgHoldWinners: holdOf((t) => isWin(t) === true),
      avgHoldLosers: holdOf((t) => isWin(t) === false),
    },
  };
}
