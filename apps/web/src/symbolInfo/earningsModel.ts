/** Earnings recap: the numbers of one report and the brief the AI recaps. Pure. */
import type { FundamentalsInfo, FundamentalsStatement } from '../api/types';
import type { EarningsEvent } from '../events/api';

const DAY_S = 86_400;
/** Largest brief sent to the model. */
export const MAX_RECAP_CHARS = 6000;
/** |surprise| below this counts as in line (percent). */
const IN_LINE_PCT = 1;

export type ReportTiming = 'bmo' | 'amc' | 'unknown';

export interface LastReport {
  t: number;
  /** America/New_York calendar day (UTC day for a date-only time), YYYY-MM-DD. */
  date: string;
  timing: ReportTiming;
  epsActual: number;
  epsEstimate: number | null;
  surprisePercent: number | null;
}

/** Daily bars as parallel arrays (the engine's `BarColumns` fits). */
export interface DailyBars {
  time: ArrayLike<number>;
  open: ArrayLike<number>;
  close: ArrayLike<number>;
  volume: ArrayLike<number>;
}

export interface Reaction {
  /** Day of the reaction session, YYYY-MM-DD. */
  day: string;
  priorClose: number | null;
  gapPct: number | null;
  dayPct: number | null;
  spyDayPct: number | null;
  /** `dayPct - spyDayPct`. */
  excessPct: number | null;
  /** Close of the 5th session (reaction day + 4) against the prior close; null while it is not in yet. */
  drift5Pct: number | null;
  /** Reaction-day volume over the average of up to 20 sessions before it. */
  relVolume: number | null;
  /** The reaction session is today's and has not closed: the day move is intraday. */
  sessionOpen: boolean;
}

export interface TrendQuarter {
  /** Period end, YYYY-MM-DD. */
  period: string;
  revenue: number | null;
  netIncome: number | null;
  eps: number | null;
  /** Net income over revenue, percent. */
  netMarginPct: number | null;
}

export interface QuarterTrend {
  quarters: TrendQuarter[];
  /** What the growth figures compare the latest quarter with. */
  basis: 'yoy' | 'qoq' | null;
  revenueGrowthPct: number | null;
  netIncomeGrowthPct: number | null;
  epsGrowthPct: number | null;
  trailingPE: number | null;
  forwardPE: number | null;
  profitMarginPct: number | null;
}

export interface EpsHistory {
  quarters: number;
  beats: number;
  misses: number;
  inLine: number;
  /** Average surprise in percent over the quarters that have one. */
  avgSurprisePct: number | null;
}

const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const numOrNull = (v: unknown): number | null => (isNum(v) ? v : null);

const nyFmt = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'America/New_York',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

/** Calendar day and minutes since midnight of a unix time in New York. */
function nyParts(t: number): { date: string; minutes: number } {
  const p: Record<string, string> = {};
  for (const x of nyFmt.formatToParts(new Date(t * 1000))) p[x.type] = x.value;
  return {
    date: `${p.year}-${p.month}-${p.day}`,
    minutes: Number(p.hour) * 60 + Number(p.minute),
  };
}

const utcDay = (t: number): string => new Date(t * 1000).toISOString().slice(0, 10);

/** Session day of a bar: date-only (UTC midnight) times read in UTC, others in New York. */
export const sessionDay = (t: number): string => (t % DAY_S === 0 ? utcDay(t) : nyParts(t).date);

/** Report date and timing from the event time (date-only times have no timing). */
export function reportTiming(t: number): { date: string; timing: ReportTiming } {
  if (t % DAY_S === 0) return { date: utcDay(t), timing: 'unknown' };
  const { date, minutes } = nyParts(t);
  if (minutes === 0) return { date, timing: 'unknown' };
  if (minutes < 9 * 60 + 30) return { date, timing: 'bmo' };
  if (minutes >= 16 * 60) return { date, timing: 'amc' };
  return { date, timing: 'unknown' };
}

/** Latest report with an actual EPS at or before `nowSec`; null when there is none. */
export function lastReport(
  earnings: readonly EarningsEvent[] | undefined,
  nowSec: number,
): LastReport | null {
  let best: EarningsEvent | null = null;
  for (const e of earnings ?? []) {
    if (!isNum(e.t) || e.t > nowSec || !isNum(e.epsActual)) continue;
    if (!best || e.t > best.t) best = e;
  }
  if (!best || !isNum(best.epsActual)) return null;
  return {
    t: best.t,
    ...reportTiming(best.t),
    epsActual: best.epsActual,
    epsEstimate: numOrNull(best.epsEstimate),
    surprisePercent: surprise(best),
  };
}

function surprise(e: EarningsEvent): number | null {
  if (isNum(e.surprisePercent)) return e.surprisePercent;
  if (isNum(e.epsActual) && isNum(e.epsEstimate) && e.epsEstimate !== 0)
    return ((e.epsActual - e.epsEstimate) / Math.abs(e.epsEstimate)) * 100;
  return null;
}

const pct = (a: number, b: number): number | null => (b !== 0 ? (a / b - 1) * 100 : null);

interface Session {
  day: string;
  open: number;
  close: number;
  volume: number;
}

function sessions(bars: DailyBars | null | undefined): Session[] {
  const out: Session[] = [];
  if (!bars) return out;
  for (let i = 0; i < bars.time.length; i++) {
    const time = bars.time[i];
    const close = bars.close[i];
    if (!isNum(time) || !isNum(close)) continue;
    const open = bars.open[i];
    const volume = bars.volume[i];
    out.push({
      day: sessionDay(time),
      open: isNum(open) ? open : NaN,
      close,
      volume: isNum(volume) ? volume : NaN,
    });
  }
  return out.sort((a, b) => (a.day < b.day ? -1 : a.day > b.day ? 1 : 0));
}

/** Furthest a reaction session may lie after the report date (weekends, holidays) before bars are taken as missing. */
const MAX_REACTION_GAP_DAYS = 5;

const dayDiff = (a: string, b: string): number =>
  (Date.parse(`${a}T00:00:00Z`) - Date.parse(`${b}T00:00:00Z`)) / (DAY_S * 1000);

/**
 * The price reaction to `report`; null when the bars do not reach the reaction session (or the
 * first session found is more than 5 days after the report: a gap in the bars). `nowSec` marks
 * a session that is still open.
 */
export function reaction(
  bars: DailyBars | null | undefined,
  spyBars: DailyBars | null | undefined,
  report: Pick<LastReport, 'date' | 'timing'>,
  nowSec: number = Date.now() / 1000,
): Reaction | null {
  const s = sessions(bars);
  const idx = s.findIndex((x) =>
    report.timing === 'amc' ? x.day > report.date : x.day >= report.date,
  );
  if (idx < 0) return null;
  const day = s[idx]!;
  if (dayDiff(day.day, report.date) > MAX_REACTION_GAP_DAYS) return null;
  const nowNy = nyParts(nowSec);
  const isOpen = (d: string): boolean => d === nowNy.date && nowNy.minutes < 16 * 60;
  const sessionOpen = isOpen(day.day);
  const prev = idx > 0 ? s[idx - 1]! : null;
  const prior = prev ? prev.close : null;
  const gapPct = prior !== null && isNum(day.open) ? pct(day.open, prior) : null;
  const dayPct = prior !== null ? pct(day.close, prior) : null;

  const spy = sessions(spyBars);
  const si = spy.findIndex((x) => x.day === day.day);
  const spyPrior = si > 0 ? spy[si - 1]!.close : null;
  const spyDayPct = si >= 0 && spyPrior !== null ? pct(spy[si]!.close, spyPrior) : null;

  const fifth = s[idx + 4];
  const drift5Pct =
    prior !== null && fifth && !isOpen(fifth.day) && !sessionOpen ? pct(fifth.close, prior) : null;

  const before = s
    .slice(Math.max(0, idx - 20), idx)
    .map((x) => x.volume)
    .filter((v) => isNum(v) && v > 0);
  const avg = before.length >= 5 ? before.reduce((a, b) => a + b, 0) / before.length : 0;
  const relVolume = !sessionOpen && avg > 0 && isNum(day.volume) ? day.volume / avg : null;

  return {
    day: day.day,
    priorClose: prior,
    gapPct,
    dayPct,
    spyDayPct,
    excessPct: dayPct !== null && spyDayPct !== null ? dayPct - spyDayPct : null,
    drift5Pct,
    relVolume,
    sessionOpen,
  };
}

const norm = (name: string): string => name.toLowerCase().replace(/[^a-z0-9]/g, '');
const REVENUE = ['totalrevenue', 'revenue', 'operatingrevenue', 'sales', 'totalrevenues'];
const NET_INCOME = [
  'netincome',
  'netincomecommonstockholders',
  'netincomeapplicabletocommonshares',
  'netincomecontinuousoperations',
];
const EPS = ['dilutedeps', 'epsdiluted', 'dilutedepsx', 'epsdilutedcontinuingoperations'];

function rowValues(
  rows: FundamentalsStatement['rows'],
  aliases: readonly string[],
): (number | null)[] | null {
  const byName = new Map<string, (number | null)[]>();
  for (const [k, v] of Object.entries(rows)) byName.set(norm(k), v);
  for (const a of aliases) {
    const v = byName.get(a);
    if (v) return v;
  }
  return null;
}

const growth = (now: number | null, then: number | null): number | null =>
  now !== null && then !== null && then !== 0 ? ((now - then) / Math.abs(then)) * 100 : null;

/**
 * The last (up to 5) quarters known when the report came out, with growth of the latest one
 * (year over year when 5 quarters exist, else quarter over quarter).
 */
export function quarterTrend(
  income: FundamentalsStatement | null | undefined,
  info: FundamentalsInfo | null | undefined,
  report: Pick<LastReport, 't' | 'date'>,
): QuarterTrend | null {
  const quarters: TrendQuarter[] = [];
  if (income) {
    const rev = rowValues(income.rows, REVENUE);
    const net = rowValues(income.rows, NET_INCOME);
    const eps = rowValues(income.rows, EPS);
    const cutoff = report.t + 7 * DAY_S;
    const all: TrendQuarter[] = [];
    income.periods.forEach((period, i) => {
      const avail = income.availableAt?.[i];
      if (avail) {
        const ms = Date.parse(`${avail.slice(0, 10)}T00:00:00Z`);
        if (!Number.isNaN(ms) && ms / 1000 > cutoff) return;
      } else if (period.slice(0, 10) > report.date) return;
      const revenue = numOrNull(rev?.[i]);
      const netIncome = numOrNull(net?.[i]);
      const e = numOrNull(eps?.[i]);
      if (revenue === null && netIncome === null && e === null) return;
      all.push({
        period: period.slice(0, 10),
        revenue,
        netIncome,
        eps: e,
        netMarginPct:
          revenue !== null && netIncome !== null && revenue !== 0
            ? (netIncome / revenue) * 100
            : null,
      });
    });
    all.sort((a, b) => (a.period < b.period ? -1 : a.period > b.period ? 1 : 0));
    quarters.push(...all.slice(-5));
  }
  const trailingPE = numOrNull(info?.trailingPE);
  const forwardPE = numOrNull(info?.forwardPE);
  const rawMargin = (info as { profitMargins?: unknown } | null | undefined)?.profitMargins;
  const profitMarginPct = isNum(rawMargin) ? rawMargin * 100 : null;
  if (
    quarters.length === 0 &&
    trailingPE === null &&
    forwardPE === null &&
    profitMarginPct === null
  )
    return null;

  const latest = quarters[quarters.length - 1];
  const base =
    quarters.length >= 5
      ? quarters[0]
      : quarters.length >= 2
        ? quarters[quarters.length - 2]
        : undefined;
  return {
    quarters,
    basis: latest && base ? (quarters.length >= 5 ? 'yoy' : 'qoq') : null,
    revenueGrowthPct: latest && base ? growth(latest.revenue, base.revenue) : null,
    netIncomeGrowthPct: latest && base ? growth(latest.netIncome, base.netIncome) : null,
    epsGrowthPct: latest && base ? growth(latest.eps, base.eps) : null,
    trailingPE,
    forwardPE,
    profitMarginPct,
  };
}

/** Beats, misses and in-line quarters among the last 8 reports (newest first in the input or not). */
export function epsHistory(earnings: readonly EarningsEvent[] | undefined): EpsHistory | null {
  const reported = (earnings ?? [])
    .filter((e) => isNum(e.t) && isNum(e.epsActual))
    .sort((a, b) => b.t - a.t)
    .slice(0, 8);
  if (reported.length === 0) return null;
  let beats = 0;
  let misses = 0;
  let inLine = 0;
  const known: number[] = [];
  for (const e of reported) {
    const s = surprise(e);
    if (s === null) continue;
    known.push(s);
    if (s > IN_LINE_PCT) beats++;
    else if (s < -IN_LINE_PCT) misses++;
    else inLine++;
  }
  return {
    quarters: reported.length,
    beats,
    misses,
    inLine,
    avgSurprisePct: known.length ? known.reduce((a, b) => a + b, 0) / known.length : null,
  };
}

const NA = 'n/a';
const sign = (v: number, d = 1): string => `${v >= 0 ? '+' : ''}${v.toFixed(d)}%`;
const fPct = (v: number | null, d = 1): string => (v === null ? NA : sign(v, d));
const fNum = (v: number | null, d = 2): string => (v === null ? NA : v.toFixed(d));

function fBig(v: number | null): string {
  if (v === null) return NA;
  const a = Math.abs(v);
  const [div, unit] =
    a >= 1e9 ? [1e9, 'B'] : a >= 1e6 ? [1e6, 'M'] : a >= 1e3 ? [1e3, 'K'] : [1, ''];
  return `${(v / div).toFixed(div === 1 ? 2 : 1)}${unit}`;
}

export const TIMING_LABEL: Record<ReportTiming, string> = {
  bmo: 'before the open',
  amc: 'after the close',
  unknown: 'timing unknown (reaction measured from the first session on or after the report date)',
};

/** Plain-text facts for the model, `n/a` where a value is missing; at most `MAX_RECAP_CHARS`. */
export function earningsBrief(o: {
  symbol: string;
  name?: string | null;
  report: LastReport;
  reaction: Reaction | null;
  trend: QuarterTrend | null;
  history: EpsHistory | null;
  currency?: string | null;
  /** Of the quarterly statements, when known (an ADR reports in its home currency). */
  statementCurrency?: string | null;
}): string {
  const { report: r, reaction: x, trend: tr, history: h } = o;
  const cur = o.currency ? ` ${o.currency}` : '';
  const lines: string[] = [];
  lines.push(`Earnings report: ${o.symbol}${o.name ? ` (${o.name})` : ''}`);
  lines.push(`Report date: ${r.date}, ${TIMING_LABEL[r.timing]}`);
  lines.push(
    `EPS actual ${fNum(r.epsActual)}${cur} vs estimate ${fNum(r.epsEstimate)}${cur}; surprise ${fPct(r.surprisePercent)}`,
  );
  lines.push('');
  lines.push(`Price reaction (session ${x?.day ?? NA})`);
  lines.push(`- prior close: ${fNum(x?.priorClose ?? null)}${cur}`);
  lines.push(`- gap (open vs prior close): ${fPct(x?.gapPct ?? null)}`);
  lines.push(`- day (close vs prior close): ${fPct(x?.dayPct ?? null)}`);
  lines.push(
    `- SPY same day: ${fPct(x?.spyDayPct ?? null)}; excess vs SPY: ${fPct(x?.excessPct ?? null)}`,
  );
  lines.push(`- drift after 5 sessions (vs prior close): ${fPct(x?.drift5Pct ?? null)}`);
  lines.push(
    `- volume vs 20-session average: ${x?.relVolume != null ? `${x.relVolume.toFixed(1)}x` : NA}`,
  );
  if (x?.sessionOpen) lines.push('Reaction session still open; day move is intraday.');
  lines.push('');
  lines.push(
    `Quarterly trend (oldest to newest; statement figures in ${o.statementCurrency || 'currency units'})`,
  );
  if (tr && tr.quarters.length) {
    for (const q of tr.quarters)
      lines.push(
        `- ${q.period}: revenue ${fBig(q.revenue)}, net income ${fBig(q.netIncome)}, diluted EPS ${fNum(q.eps)}, net margin ${q.netMarginPct === null ? NA : `${q.netMarginPct.toFixed(1)}%`}`,
      );
    if (tr.basis)
      lines.push(
        `- latest quarter ${tr.basis === 'yoy' ? 'year over year' : 'quarter over quarter'}: revenue ${fPct(tr.revenueGrowthPct)}, net income ${fPct(tr.netIncomeGrowthPct)}, EPS ${fPct(tr.epsGrowthPct)}`,
      );
  } else lines.push('- not available');
  if (tr)
    lines.push(
      `Valuation: trailing P/E ${fNum(tr.trailingPE, 1)}, forward P/E ${fNum(tr.forwardPE, 1)}, profit margin ${tr.profitMarginPct === null ? NA : `${tr.profitMarginPct.toFixed(1)}%`}`,
    );
  lines.push('');
  lines.push(
    h
      ? `EPS history (last ${h.quarters} reports): ${h.beats} beats, ${h.misses} misses, ${h.inLine} in line; average surprise ${fPct(h.avgSurprisePct)}`
      : 'EPS history: not available',
  );
  const text = lines.join('\n');
  return text.length > MAX_RECAP_CHARS ? text.slice(0, MAX_RECAP_CHARS) : text;
}

export interface Recap {
  report: LastReport;
  reaction: Reaction | null;
  trend: QuarterTrend | null;
  history: EpsHistory | null;
  brief: string;
}

/** Everything the recap shows and sends, from the loaded data; null without a reported quarter. */
export function buildRecap(o: {
  symbol: string;
  name?: string | null;
  earnings: readonly EarningsEvent[] | undefined;
  bars: DailyBars | null | undefined;
  spyBars: DailyBars | null | undefined;
  fundamentals:
    { info?: FundamentalsInfo | null; income?: FundamentalsStatement | null } | undefined;
  now: number;
}): Recap | null {
  const report = lastReport(o.earnings, o.now);
  if (!report) return null;
  // SPY has no relative reaction: its own day is the market's.
  const rx = reaction(o.bars, o.symbol === 'SPY' ? o.bars : o.spyBars, report, o.now);
  const info = o.fundamentals?.info ?? null;
  const trend = quarterTrend(o.fundamentals?.income, info, report);
  const history = epsHistory(o.earnings);
  const brief = earningsBrief({
    symbol: o.symbol,
    name: o.name ?? info?.longName ?? null,
    report,
    reaction: rx,
    trend,
    history,
    currency: info?.currency ?? null,
    statementCurrency: info?.financialCurrency ?? null,
  });
  return { report, reaction: rx, trend, history, brief };
}
