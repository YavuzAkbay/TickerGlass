/**
 * The text the journal coach gets: the statistics as compact lines (computed in code, the model
 * only explains them). No notes, no symbols beyond the best and worst trade.
 */
import type { GroupStats, JournalScope, JournalStats } from '@tickerglass/portfolio';

/** Rows per group table; the rest is cut by trade count. */
export const MAX_GROUP_ROWS = 12;
/** About 2 500 tokens. */
export const MAX_BRIEF_CHARS = 9000;

const clean = (s: string): string => s.replace(/\s+/g, ' ').trim().slice(0, 40);
const num = (v: number, d = 2): string => v.toFixed(d);
const signed = (v: number, d = 2): string => `${v > 0 ? '+' : ''}${v.toFixed(d)}`;
const pct = (v: number): string => `${Math.round(v * 100)}%`;

function stats(g: GroupStats): string {
  const parts = [`n ${g.n}`, `win ${pct(g.winRate)}`];
  if (g.avgR !== null) parts.push(`avgR ${signed(g.avgR)}${g.nR < g.n ? ` (nR ${g.nR})` : ''}`);
  if (g.avgWinR !== null) parts.push(`avgWinR ${signed(g.avgWinR)}`);
  if (g.avgLossR !== null) parts.push(`avgLossR ${signed(g.avgLossR)}`);
  if (g.profitFactor !== null)
    parts.push(`PF ${num(g.profitFactor)}${g.pfBasis === 'r' ? ' (on R)' : ''}`);
  else if (g.pfInfinite) parts.push('PF n/a (no losses)');
  if (g.totalPnl !== null && g.currency)
    parts.push(
      `P&L ${signed(g.totalPnl)} ${g.currency}${g.pnlN < g.n ? ` (${g.pnlN} of ${g.n} trades)` : ''}`,
    );
  else if (g.mixedCurrency) parts.push('P&L mixed currencies');
  if (g.avgHoldDays !== null) parts.push(`hold ${num(g.avgHoldDays, 1)}d`);
  return parts.join(', ') + (g.small ? ' (few trades)' : '');
}

function table(label: string, rows: GroupStats[]): string[] {
  if (rows.length === 0) return [];
  const shown = [...rows].sort((a, b) => b.n - a.n).slice(0, MAX_GROUP_ROWS);
  const keep = new Set(shown);
  // Keep the table's own order (weekday, hold) for the rows that stay.
  const lines = rows.filter((r) => keep.has(r)).map((r) => `${label} ${clean(r.key)}: ${stats(r)}`);
  if (rows.length > shown.length)
    lines.push(`(${rows.length - shown.length} more ${label} rows left out)`);
  return lines;
}

function extreme(label: string, e: GroupStats['best']): string | null {
  if (!e) return null;
  const v =
    e.kind === 'r'
      ? `${signed(e.value)}R`
      : `${signed(e.value)}${e.currency ? ` ${e.currency}` : ''}`;
  return `${label} ${clean(e.symbol)} ${v}`;
}

export function coachBrief(
  s: JournalStats,
  o: { portfolioName: string; scope: JournalScope },
): string {
  const d = s.discipline;
  const hold = (v: number | null) => (v === null ? 'n/a' : `${num(v, 1)}d`);
  const lines: string[] = [
    `TRADE JOURNAL STATS for portfolio "${clean(o.portfolioName)}", scope: ${
      o.scope === 'journaled' ? 'journaled trades only' : 'all closed trades'
    }.`,
    'Win = profit after fees (or R above 0 when there is no P&L). R = result divided by the money risked to the stop.',
    `Overall: ${stats(s.overall)}`,
    [extreme('best', s.overall.best), extreme('worst', s.overall.worst)].filter(Boolean).join(', '),
    `Not scored: ${s.counts.partial} partly closed, ${s.counts.open} still open.`,
    `Discipline: stop set on ${pct(d.stopRate)} of ${d.entries} entries; plans ${d.planned} planned, ${d.filled} filled, ${d.cancelled} cancelled; ${d.overLoss} trades lost more than 1.2R; max consecutive losses ${d.maxLossStreak}; avg hold winners ${hold(d.avgHoldWinners)} vs losers ${hold(d.avgHoldLosers)}.`,
    ...table('setup', s.bySetup),
    ...table('tag', s.byTag),
    ...table('weekday', s.byWeekday),
    ...table('hold', s.byHold),
    ...table('side', s.bySide),
  ].filter((l) => l !== '');
  let out = lines.join('\n');
  if (out.length > MAX_BRIEF_CHARS) out = out.slice(0, MAX_BRIEF_CHARS - 1) + '…';
  return out;
}
