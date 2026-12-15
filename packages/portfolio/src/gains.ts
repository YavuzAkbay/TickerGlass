/**
 * Realized gains report: one line per cost slice of every sale in the ledger (both cost methods),
 * with holding period, short/long term, tax year and base-currency amounts. Pure, no DOM.
 * Informational only: no wash-sale or country-specific rules.
 *
 * Calendar choices: dates, holding days, terms and tax years use the viewer's LOCAL calendar day
 * (a trade at 1 Jan 00:30 local belongs to January even when its UTC instant is December), like
 * the income buckets.
 */
import type { HistoricalFx } from './fxHistory';
import { rateResolver } from './income';
import type { Realization } from './ledger';

export type TermSplit = '1y' | 'none';
export type Term = 'short' | 'long' | 'none';
export interface TaxYearStart {
  /** 1..12 */
  month: number;
  /** 1..31 (Feb 29 is allowed: in other years it starts on 1 March). */
  day: number;
}

export const DEFAULT_TAX_YEAR_START: TaxYearStart = { month: 1, day: 1 };

/** How the base-currency amounts of a line were found. */
export type GainFx = 'ok' | 'live' | 'missing';

export interface GainLine {
  txId: string;
  symbol: string;
  currency: string;
  /** Instants of the buy and the sale. */
  acquired: string;
  sold: string;
  /** Local `YYYY-MM-DD` of both. */
  acquiredDay: string;
  soldDay: string;
  quantity: number;
  /** The sale's net proceeds, pro rata by quantity, position currency. */
  proceeds: number;
  /** Slice cost with buy fees. */
  cost: number;
  gain: number;
  holdingDays: number;
  term: Term;
  /** The year the tax year starts in (2025 for 6 Apr 2025 to 5 Apr 2026 when it starts 6 Apr). */
  taxYear: number;
  /** Null when `fx` is `'missing'`. */
  proceedsBase: number | null;
  costBase: number | null;
  gainBase: number | null;
  fx: GainFx;
}

export interface GainsOptions {
  base: string;
  historical: HistoricalFx | undefined;
  live: (ccy: string) => number | null | undefined;
  termSplit: TermSplit;
  taxYearStart: TaxYearStart;
}

const DAY_MS = 86_400_000;
const pad2 = (n: number): string => String(n).padStart(2, '0');

const usable = (r: number | null | undefined): r is number =>
  typeof r === 'number' && Number.isFinite(r) && r > 0;

/** Local calendar parts of an instant. */
function localParts(d: Date): { y: number; m: number; d: number } {
  return { y: d.getFullYear(), m: d.getMonth() + 1, d: d.getDate() };
}

const dayNumber = (p: { y: number; m: number; d: number }): number =>
  Math.round(Date.UTC(p.y, p.m - 1, p.d) / DAY_MS);

export const localIsoDay = (iso: string): string => {
  const p = localParts(new Date(iso));
  return `${p.y}-${pad2(p.m)}-${pad2(p.d)}`;
};

/**
 * Long term: sold strictly after the first anniversary of the buy day (US style, "more than one
 * year"). The anniversary of 29 Feb is 28 Feb. Sold exactly one year later is still short.
 */
export function termOf(acquired: string, sold: string, split: TermSplit): Term {
  if (split === 'none') return 'none';
  const a = localParts(new Date(acquired));
  const leapDay = a.m === 2 && a.d === 29;
  const anniversary = dayNumber({ y: a.y + 1, m: a.m, d: leapDay ? 28 : a.d });
  return dayNumber(localParts(new Date(sold))) > anniversary ? 'long' : 'short';
}

/** The tax year (by its start year) a local day falls in. */
export function taxYearOf(sold: string, start: TaxYearStart): number {
  const p = localParts(new Date(sold));
  return p.m > start.month || (p.m === start.month && p.d >= start.day) ? p.y : p.y - 1;
}

/** Report lines for every realization slice, in sale order. Unparseable times are skipped. */
export function gainLines(realizations: readonly Realization[], o: GainsOptions): GainLine[] {
  const rateAt = rateResolver(o.base, o.historical, o.live);
  const out: GainLine[] = [];
  for (const r of realizations) {
    if (Number.isNaN(Date.parse(r.time)) || !(r.quantity > 0)) continue;
    const soldRate = rateAt(r.currency, r.time);
    for (const s of r.slices) {
      if (Number.isNaN(Date.parse(s.time))) continue;
      const proceeds = (r.proceeds * s.quantity) / r.quantity;
      const costRate = rateAt(r.currency, s.time);
      let fx: GainFx = 'ok';
      let proceedsBase: number | null = null;
      let costBase: number | null = null;
      if (usable(soldRate) && usable(costRate)) {
        proceedsBase = proceeds * soldRate;
        costBase = s.cost * costRate;
        // A foreign line without a usable historical rate (lookup not loaded, failed, or no row for
        // that day) is converted at today's rate.
        const fellBack = (time: string) =>
          r.currency !== o.base && !usable(o.historical?.(r.currency, time));
        if (fellBack(r.time) || fellBack(s.time)) fx = 'live';
      } else fx = 'missing';
      out.push({
        txId: r.txId,
        symbol: r.symbol,
        currency: r.currency,
        acquired: s.time,
        sold: r.time,
        acquiredDay: localIsoDay(s.time),
        soldDay: localIsoDay(r.time),
        quantity: s.quantity,
        proceeds,
        cost: s.cost,
        gain: proceeds - s.cost,
        holdingDays: Math.max(
          0,
          dayNumber(localParts(new Date(r.time))) - dayNumber(localParts(new Date(s.time))),
        ),
        term: termOf(s.time, r.time, o.termSplit),
        taxYear: taxYearOf(r.time, o.taxYearStart),
        proceedsBase,
        costBase,
        gainBase: proceedsBase !== null && costBase !== null ? proceedsBase - costBase : null,
        fx,
      });
    }
  }
  return out;
}

/** Tax years with at least one sale, newest first. */
export function gainYears(lines: readonly GainLine[]): number[] {
  return [...new Set(lines.map((l) => l.taxYear))].sort((a, b) => b - a);
}

export interface GainAmounts {
  proceeds: number;
  cost: number;
  gain: number;
  /** Gain of short / long term lines (zero when the term split is off). */
  short: number;
  long: number;
}

const zero = (): GainAmounts => ({ proceeds: 0, cost: 0, gain: 0, short: 0, long: 0 });

function add(into: GainAmounts, proceeds: number, cost: number, term: Term): void {
  const gain = proceeds - cost;
  into.proceeds += proceeds;
  into.cost += cost;
  into.gain += gain;
  if (term === 'short') into.short += gain;
  else if (term === 'long') into.long += gain;
}

export interface SymbolGains {
  symbol: string;
  currency: string;
  quantity: number;
  proceeds: number;
  cost: number;
  gain: number;
  /** Null when no line of the symbol has a base amount. */
  gainBase: number | null;
}

export interface GainsSummary {
  /** Own-currency totals, one per currency. */
  byCurrency: Record<string, GainAmounts>;
  /** Base-currency totals of the lines with a rate. */
  base: GainAmounts;
  /** Lines left out of the base totals (no rate at all). */
  missingFx: number;
  /** Lines converted at today's rate (no historical rate). */
  liveFx: number;
  /** Largest absolute gain first (base when known, else own). */
  bySymbol: SymbolGains[];
}

/** Totals of already year-filtered lines. */
export function summarizeGains(lines: readonly GainLine[]): GainsSummary {
  const byCurrency: Record<string, GainAmounts> = {};
  const base = zero();
  const symbols = new Map<string, SymbolGains>();
  let missingFx = 0;
  let liveFx = 0;
  for (const l of lines) {
    add((byCurrency[l.currency] ??= zero()), l.proceeds, l.cost, l.term);
    if (l.proceedsBase !== null && l.costBase !== null) {
      add(base, l.proceedsBase, l.costBase, l.term);
      if (l.fx === 'live') liveFx++;
    } else missingFx++;
    let s = symbols.get(l.symbol);
    if (!s) {
      s = {
        symbol: l.symbol,
        currency: l.currency,
        quantity: 0,
        proceeds: 0,
        cost: 0,
        gain: 0,
        gainBase: null,
      };
      symbols.set(l.symbol, s);
    }
    s.quantity += l.quantity;
    s.proceeds += l.proceeds;
    s.cost += l.cost;
    s.gain += l.gain;
    if (l.gainBase !== null) s.gainBase = (s.gainBase ?? 0) + l.gainBase;
  }
  const key = (s: SymbolGains) => Math.abs(s.gainBase ?? s.gain);
  const bySymbol = [...symbols.values()].sort(
    (a, b) => key(b) - key(a) || (a.symbol < b.symbol ? -1 : 1),
  );
  return { byCurrency, base, missingFx, liveFx, bySymbol };
}
