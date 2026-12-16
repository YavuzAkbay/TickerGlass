/** Pure helpers of the institutional-holders (13F) section. */
import type { Holder, HoldersSummary } from '../api/holders';
import { fmtCompact } from '../sidebar/format';

export type HolderChip = 'all' | 'added' | 'reduced' | 'new' | 'closed';

export const HOLDER_CHIPS: readonly HolderChip[] = ['all', 'added', 'reduced', 'new', 'closed'];

/** Holders of the active chip; `closed` has its own list, so it yields no holder rows. */
export function filterHolders(list: Holder[], chip: HolderChip): Holder[] {
  switch (chip) {
    case 'all':
      return list;
    case 'closed':
      return [];
    default:
      return list.filter((h) => h.status === chip);
  }
}

/** Chips worth showing: all, plus the ones that have something behind them. */
export function availableChips(
  list: Holder[],
  closedCount: number,
  summary?: Pick<HoldersSummary, 'closed'> | null,
): HolderChip[] {
  const has = (s: Holder['status']) => list.some((h) => h.status === s);
  const out: HolderChip[] = ['all'];
  if (has('added')) out.push('added');
  if (has('reduced')) out.push('reduced');
  if (has('new')) out.push('new');
  if (closedCount > 0 || (summary?.closed ?? 0) > 0) out.push('closed');
  return out;
}

const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/** Tone class of a signed change. */
export const tone = (v: number | null | undefined): 'up' | 'down' | '' =>
  !isNum(v) || v === 0 ? '' : v > 0 ? 'up' : 'down';

/** `+1.2M`, `-340K`, `0` or an em dash. */
export function fmtSigned(v: number | null | undefined): string {
  if (!isNum(v)) return '—';
  if (v === 0) return '0';
  return `${v > 0 ? '+' : '-'}${fmtCompact(Math.abs(v))}`;
}

/** `+4.2%` / `-12%`; null (e.g. a new position) gives an empty string. */
export function fmtPct(v: number | null | undefined): string {
  if (!isNum(v)) return '';
  if (v === 0) return '0%';
  const a = Math.abs(v);
  return `${v > 0 ? '+' : '-'}${a >= 100 ? a.toFixed(0) : a.toFixed(1)}%`;
}

/** Change of a holder as shown in the table: "New" holders have no percentage. */
export function changeParts(h: Pick<Holder, 'status' | 'change' | 'change_pct'>): {
  isNew: boolean;
  delta: string;
  pct: string;
  tone: 'up' | 'down' | '';
} {
  const isNew = h.status === 'new';
  return {
    isNew,
    delta: fmtSigned(h.change),
    pct: isNew ? '' : fmtPct(h.change_pct),
    tone: isNew ? 'up' : tone(h.change),
  };
}

/** Percent change between two totals, null without a usable base. */
export function pctChange(now: number | null | undefined, prev: number | null | undefined) {
  if (!isNum(now) || !isNum(prev) || prev <= 0) return null;
  return ((now - prev) / prev) * 100;
}

/** Institutional shares as a percent of shares outstanding, null when either is unknown. */
export function pctOfOutstanding(
  shares: number | null | undefined,
  outstanding: number | null | undefined,
): number | null {
  if (!isNum(shares) || !isNum(outstanding) || outstanding <= 0) return null;
  return (shares / outstanding) * 100;
}

/** `YYYY-MM-DD` as e.g. "Sep 30, 2026" (UTC); anything else is returned as is. */
export function fmtPeriod(iso: string | null | undefined): string {
  if (!iso) return '—';
  const ms = Date.parse(`${iso}T00:00:00Z`);
  if (Number.isNaN(ms)) return iso;
  return new Date(ms).toLocaleDateString('en-US', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    timeZone: 'UTC',
  });
}
