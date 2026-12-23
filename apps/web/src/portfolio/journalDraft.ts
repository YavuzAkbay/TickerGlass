/** Journal entry form state <-> API body. Pure. */
import { rMultiple, type ClosedLot } from '@tickerglass/portfolio';
import type { JournalEntry, JournalIn, PlanSide, PlanStatus } from '../api/portfolio';
import { parseTyped } from './txForm';

export const MAX_TAGS = 20;
export const MAX_TAG_CHARS = 40;
export const MAX_SETUP = 80;
export const MAX_SYMBOL = 32;

export interface JournalDraft {
  transactionId: string | null;
  symbol: string;
  setup: string;
  tags: string[];
  /** Typed numbers; '' = none. */
  stop: string;
  rMultiple: string;
  /** Trade plan; null status = an ordinary entry (the plan fields are then kept as they are). */
  status: PlanStatus | null;
  side: PlanSide | null;
  entry: string;
  target: string;
  quantity: string;
}

export type JournalDraftErrors = Partial<
  Record<
    'symbol' | 'setup' | 'stop' | 'rMultiple' | 'side' | 'entry' | 'target' | 'quantity',
    string
  >
>;

const typed = (n: number | null): string => (n === null ? '' : String(n));

export function draftFromEntry(e: JournalEntry): JournalDraft {
  return {
    transactionId: e.transactionId,
    symbol: e.symbol ?? '',
    setup: e.setup ?? '',
    tags: [...e.tags],
    stop: e.stop === null ? '' : String(e.stop),
    rMultiple: e.rMultiple === null ? '' : String(e.rMultiple),
    status: e.status,
    side: e.side,
    entry: typed(e.entry),
    target: typed(e.target),
    quantity: typed(e.quantity),
  };
}

/** Add tags typed as `a, b` to `tags`: trimmed, deduplicated, capped at MAX_TAGS / MAX_TAG_CHARS. */
export function addTags(tags: readonly string[], input: string): string[] {
  const out = [...tags];
  for (const raw of input.split(',')) {
    const tag = raw.trim().slice(0, MAX_TAG_CHARS);
    if (tag && !out.includes(tag) && out.length < MAX_TAGS) out.push(tag);
  }
  return out;
}

export type DraftResult =
  { ok: true; value: JournalIn } | { ok: false; errors: JournalDraftErrors };

export function draftToIn(d: JournalDraft, noteId: string | null): DraftResult {
  const errors: JournalDraftErrors = {};
  const symbol = d.symbol.trim().toUpperCase();
  if (symbol.length > MAX_SYMBOL) errors.symbol = `At most ${MAX_SYMBOL} characters`;
  const setup = d.setup.trim();
  if (setup.length > MAX_SETUP) errors.setup = `At most ${MAX_SETUP} characters`;

  let stop: number | null = null;
  const s = parseTyped(d.stop);
  if (s !== null) {
    if (!Number.isFinite(s) || s < 0) errors.stop = 'Must be 0 or more';
    else stop = s;
  }
  let rMultiple: number | null = null;
  const r = parseTyped(d.rMultiple);
  if (r !== null) {
    if (!Number.isFinite(r)) errors.rMultiple = 'Not a number';
    else rMultiple = r;
  }

  /** A typed price/size: null when empty; must be above 0 when given. */
  const positive = (text: string, key: 'entry' | 'target' | 'quantity'): number | null => {
    const n = parseTyped(text);
    if (n === null) return null;
    if (!Number.isFinite(n) || n <= 0) errors[key] = 'Must be above 0';
    else return n;
    return null;
  };
  const entry = positive(d.entry, 'entry');
  const target = positive(d.target, 'target');
  const quantity = positive(d.quantity, 'quantity');
  if (d.status === 'planned') {
    if (!d.side) errors.side = 'Choose long or short';
    if (entry === null && !errors.entry) errors.entry = 'Required for a plan';
    if ((stop === null || stop <= 0) && !errors.stop) errors.stop = 'Required for a plan';
    if (d.side && entry !== null && stop !== null && stop > 0) {
      const long = d.side === 'long';
      if (long ? stop >= entry : stop <= entry)
        errors.stop = `Must be ${long ? 'below' : 'above'} the entry`;
      if (target !== null && (long ? target <= entry : target >= entry))
        errors.target = `Must be ${long ? 'above' : 'below'} the entry`;
    }
  }
  if (Object.keys(errors).length > 0) return { ok: false, errors };
  return {
    ok: true,
    value: {
      transactionId: d.transactionId,
      symbol: symbol || null,
      noteId,
      setup: setup || null,
      tags: d.tags,
      stop,
      rMultiple,
      status: d.status,
      side: d.side,
      entry,
      target,
      quantity,
    },
  };
}

/** Status filter chips of the journal list. */
export type StatusFilter = 'all' | PlanStatus;

/** Entries of `status` ('all' keeps every entry, plans or not). */
export function filterByStatus(
  entries: readonly JournalEntry[],
  status: StatusFilter,
): JournalEntry[] {
  return status === 'all' ? [...entries] : entries.filter((e) => e.status === status);
}

/** Reward to risk of a plan: null without a target or on the wrong side of the entry. */
export function planRR(
  side: PlanSide | null,
  entry: number | null,
  stop: number | null,
  target: number | null,
): number | null {
  if (!side || entry === null || stop === null || target === null) return null;
  const risk = side === 'long' ? entry - stop : stop - entry;
  const reward = side === 'long' ? target - entry : entry - target;
  return risk > 0 && reward > 0 ? reward / risk : null;
}

/** Entries matching `filter`: `tag:<tag>`, `setup:<setup>`; '' keeps all. */
export function filterEntries(entries: readonly JournalEntry[], filter: string): JournalEntry[] {
  if (filter.startsWith('tag:')) {
    const tag = filter.slice(4);
    return entries.filter((e) => e.tags.includes(tag));
  }
  if (filter.startsWith('setup:')) {
    const setup = filter.slice(6);
    return entries.filter((e) => e.setup === setup);
  }
  return [...entries];
}

/** Distinct tags and setups across `entries`, sorted. */
export function filterOptions(entries: readonly JournalEntry[]): {
  tags: string[];
  setups: string[];
} {
  const tags = new Set<string>();
  const setups = new Set<string>();
  for (const e of entries) {
    for (const t of e.tags) tags.add(t);
    if (e.setup) setups.add(e.setup);
  }
  return { tags: [...tags].sort(), setups: [...setups].sort() };
}

/** Closed FIFO lots grouped by the transaction that opened them (one pass instead of one per entry). */
export function lotsByOpenTx(lots: readonly ClosedLot[]): Map<string, ClosedLot[]> {
  const by = new Map<string, ClosedLot[]>();
  for (const l of lots) {
    const list = by.get(l.openTxId);
    if (list) list.push(l);
    else by.set(l.openTxId, [l]);
  }
  return by;
}

/** R multiple of an entry: the manual override, else computed from its stop and linked trade. */
export function entryR(
  stop: number | null,
  override: number | null,
  transactionId: string | null,
  lots: ReadonlyMap<string, ClosedLot[]>,
): number | null {
  return rMultiple(stop, override, transactionId ? (lots.get(transactionId) ?? []) : []);
}
