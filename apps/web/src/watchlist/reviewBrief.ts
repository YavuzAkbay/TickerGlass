import type { SnapshotRow } from '../screener/server/snapshot';

/** Hard cap of the brief text sent to the model. */
export const MAX_REVIEW_CHARS = 10_000;
/** Rows listed with all their columns; further ones only by symbol and 1-month performance. */
export const MAX_TABLE_ROWS = 60;
/** Earnings within this many days are listed in the aggregate block. */
const EARNINGS_DAYS = 7;
const TOP_SECTORS = 6;
/** Longest title / sector name kept in the text. */
const MAX_NAME = 60;
/** Characters kept free for the "N more not in table" line. */
const REST_RESERVE = 400;

/** Upper-cased symbols without duplicates, first occurrence wins. */
export const uniqueSymbols = (symbols: readonly string[]): string[] => [
  ...new Set(symbols.map((s) => s.trim().toUpperCase()).filter(Boolean)),
];

const clip = (s: string, max = MAX_NAME): string =>
  s.length > max ? `${s.slice(0, max - 1)}…` : s;

/** The quote fields the review reads (a subset of `LiveQuote`). */
export interface ReviewQuote {
  last: number | null;
  changePercent: number | null;
}

/** Per-symbol extras from the list itself. */
export interface ReviewMeta {
  section?: string;
  flag?: string;
}

export interface ReviewRow {
  symbol: string;
  section?: string;
  flag?: string;
  last: number | null;
  chg: number | null;
  perf1w: number | null;
  perf1m: number | null;
  perf3m: number | null;
  perfYtd: number | null;
  rsi14: number | null;
  pctVsSma50: number | null;
  pctVsSma200: number | null;
  relVol: number | null;
  pctOffHi52: number | null;
  pctOffLo52: number | null;
  sector: string | null;
  daysToEarnings: number | null;
  insiderNetValue90d: number | null;
}

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const str = (v: unknown): string | null =>
  typeof v === 'string' && v.trim() ? clip(v.trim()) : null;

/**
 * One row per symbol in list order. Snapshot fields (percent values stay percent, `relVol` is a
 * ratio) are null for symbols the server does not track (crypto, indices): they get quote fields only.
 */
export function reviewRows(
  symbols: readonly string[],
  quotes: Record<string, ReviewQuote | undefined>,
  snapshot: Record<string, SnapshotRow | null | undefined>,
  meta: Record<string, ReviewMeta | undefined> = {},
): ReviewRow[] {
  return symbols.map((symbol) => {
    const q = quotes[symbol];
    const s = snapshot[symbol] ?? null;
    const m = meta[symbol];
    return {
      symbol,
      ...(m?.section ? { section: m.section } : {}),
      ...(m?.flag ? { flag: m.flag } : {}),
      last: num(q?.last),
      chg: num(q?.changePercent),
      perf1w: num(s?.perf1w),
      perf1m: num(s?.perf1m),
      perf3m: num(s?.perf3m),
      perfYtd: num(s?.perfYtd),
      rsi14: num(s?.rsi14),
      pctVsSma50: num(s?.pctVsSma50),
      pctVsSma200: num(s?.pctVsSma200),
      relVol: num(s?.relVol),
      pctOffHi52: num(s?.pctOffHi52),
      pctOffLo52: num(s?.pctOffLo52),
      sector: str(s?.sector),
      daysToEarnings: num(s?.daysToEarnings),
      insiderNetValue90d: num(s?.insiderNetValue90d),
    };
  });
}

/** Median of the non-null values; null when none. */
export function median(values: readonly (number | null)[]): number | null {
  const v = values.filter((x): x is number => x !== null).sort((a, b) => a - b);
  if (!v.length) return null;
  const mid = v.length >> 1;
  return v.length % 2 ? v[mid]! : (v[mid - 1]! + v[mid]!) / 2;
}

const fmt = (v: number | null, digits = 1): string => (v === null ? 'n/a' : v.toFixed(digits));
const pct = (v: number | null): string => (v === null ? 'n/a' : `${v.toFixed(1)}%`);
const price = (v: number | null): string =>
  v === null ? 'n/a' : Math.abs(v) >= 100 ? v.toFixed(2) : v.toPrecision(4).replace(/\.?0+$/, '');
const money = (v: number | null): string => {
  if (v === null) return 'n/a';
  const a = Math.abs(v);
  const s = a >= 1e6 ? `${(a / 1e6).toFixed(1)}M` : a >= 1e3 ? `${(a / 1e3).toFixed(0)}K` : `${a}`;
  return `${v < 0 ? '-' : ''}$${s}`;
};

const share = (count: number, of: number): string =>
  of ? `${count} of ${of} (${Math.round((count / of) * 100)}%)` : 'n/a';

const TABLE_HEAD =
  'symbol | last | chg% | 1w% | 1m% | 3m% | ytd% | rsi14 | vs50d% | vs200d% | relvol | off52wHi% | off52wLo% | sector | earnings in d | insider90d';

function tableLine(r: ReviewRow): string {
  const tags = [r.section, r.flag ? `flag ${r.flag}` : null].filter(Boolean).join(', ');
  return [
    tags ? `${r.symbol} [${tags}]` : r.symbol,
    price(r.last),
    fmt(r.chg),
    fmt(r.perf1w),
    fmt(r.perf1m),
    fmt(r.perf3m),
    fmt(r.perfYtd),
    fmt(r.rsi14, 0),
    fmt(r.pctVsSma50),
    fmt(r.pctVsSma200),
    r.relVol === null ? 'n/a' : `${r.relVol.toFixed(1)}x`,
    fmt(r.pctOffHi52),
    fmt(r.pctOffLo52),
    r.sector ? clip(r.sector) : 'n/a',
    r.daysToEarnings === null ? 'n/a' : String(r.daysToEarnings),
    money(r.insiderNetValue90d),
  ].join(' | ');
}

/**
 * Plain text for the model: an aggregate block, then a compact table (at most 60 rows in list
 * order, the rest by symbol and 1-month performance), cut to MAX_REVIEW_CHARS.
 */
export function reviewBrief(
  rows: readonly ReviewRow[],
  opts: { title: string; asOf: string },
): string {
  const total = rows.length;
  const withSma200 = rows.filter((r) => r.pctVsSma200 !== null);
  const withSma50 = rows.filter((r) => r.pctVsSma50 !== null);
  const up = rows.filter((r) => r.chg !== null && r.chg > 0).length;
  const down = rows.filter((r) => r.chg !== null && r.chg < 0).length;
  const sectors = new Map<string, number>();
  for (const r of rows)
    if (r.sector) {
      const name = clip(r.sector);
      sectors.set(name, (sectors.get(name) ?? 0) + 1);
    }
  const topSectors = [...sectors.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, TOP_SECTORS)
    .map(([name, n]) => `${name} ${n}`);
  const earnings = rows
    .filter(
      (r) =>
        r.daysToEarnings !== null && r.daysToEarnings >= 0 && r.daysToEarnings <= EARNINGS_DAYS,
    )
    .sort((a, b) => a.daysToEarnings! - b.daysToEarnings!)
    .map((r) => `${r.symbol} (${r.daysToEarnings}d)`);
  const noQuote = rows.filter((r) => r.last === null).length;
  const noSnapshot = rows.filter((r) => r.perf1m === null && r.rsi14 === null).length;

  const head = [
    `Watchlist: ${clip(opts.title)}`,
    `Data as of: ${opts.asOf}`,
    `Symbols: ${total}`,
    `Above 200-day average: ${share(withSma200.filter((r) => r.pctVsSma200! > 0).length, withSma200.length)}`,
    `Above 50-day average: ${share(withSma50.filter((r) => r.pctVsSma50! > 0).length, withSma50.length)}`,
    `Median 1-month performance: ${pct(median(rows.map((r) => r.perf1m)))}`,
    `Today: ${up} up, ${down} down`,
    `Sectors (top ${TOP_SECTORS}): ${topSectors.length ? topSectors.join(', ') : 'n/a'}`,
    `Earnings within ${EARNINGS_DAYS} days: ${earnings.length ? earnings.join(', ') : 'none'}`,
    ...(noSnapshot ? [`Rows without screener data (quote fields only): ${noSnapshot}`] : []),
    ...(noQuote ? [`Rows without quote: ${noQuote}`] : []),
    '',
    'Columns: percent values are percent; relvol is volume over its average; insider90d is net open-market insider value of the last 90 days; n/a = missing.',
    TABLE_HEAD,
  ];
  // Table rows leave room for the line that names the rows left out.
  const lines = [...head];
  let size = head.join('\n').length;
  let shown = 0;
  for (const r of rows.slice(0, MAX_TABLE_ROWS)) {
    const line = tableLine(r);
    if (size + line.length + 1 + REST_RESERVE > MAX_REVIEW_CHARS) break;
    lines.push(line);
    size += line.length + 1;
    shown++;
  }
  const rest = rows.slice(shown);
  if (rest.length) {
    const label = `${rest.length} more not in table (symbol, 1m%): `;
    let used = lines.join('\n').length + 2 + label.length;
    const parts: string[] = [];
    for (const [i, r] of rest.entries()) {
      const part = `${r.symbol} ${fmt(r.perf1m)}`;
      const tail = `, … +${rest.length - i - 1} more`;
      // Keep room for the tail that says how many are left out.
      if (used + part.length + 2 + tail.length > MAX_REVIEW_CHARS) {
        parts.push(`… +${rest.length - i} more`);
        break;
      }
      parts.push(part);
      used += part.length + 2;
    }
    lines.push('', label + parts.join(', '));
  }
  const text = lines.join('\n');
  return text.length <= MAX_REVIEW_CHARS ? text : `${text.slice(0, MAX_REVIEW_CHARS - 1)}…`;
}
