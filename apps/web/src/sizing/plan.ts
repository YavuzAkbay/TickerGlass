/** Trade plan from a position drawing (pure): defaults for the plan dialog and the journal body. */
import { positionStats } from '@tickerglass/engine';
import type { JournalIn, PlanSide } from '../api/portfolio';

/** Minimal view of a long/short position drawing. points[0] = entry, [1] = target, [2] = stop. */
export interface PositionDrawingLike {
  type: string;
  points: readonly { time: number; price: number }[];
  style: Record<string, unknown>;
}

export interface PlanDefaults {
  side: PlanSide;
  entry: number;
  stop: number;
  target: number;
  /** Units sized by the drawing's risk settings (lots times lot size); null when unknown. */
  quantity: number | null;
  /** Bar time range of the drawing, for the screenshot crop. */
  from: number;
  to: number;
}

/** A drawing price at the symbol's display decimals; 7 significant digits when unknown. */
export function roundPrice(v: number, decimals?: number | null): number {
  if (!Number.isFinite(v)) return v;
  if (typeof decimals === 'number' && Number.isInteger(decimals) && decimals >= 0)
    return Number(v.toFixed(Math.min(decimals, 12)));
  return Number(v.toPrecision(7));
}

const num = (v: unknown, fallback: number): number =>
  typeof v === 'number' && Number.isFinite(v) ? v : fallback;

/** Plan values of a position drawing, or null when it is not one or its points are unusable. */
export function planFromPosition(
  d: PositionDrawingLike,
  decimals?: number | null,
): PlanDefaults | null {
  const side: PlanSide | null =
    d.type === 'long-position' ? 'long' : d.type === 'short-position' ? 'short' : null;
  const [pe, pt, ps] = d.points;
  if (!side || !pe || !pt || !ps) return null;
  const e = { ...pe, price: roundPrice(pe.price, decimals) };
  const t = { ...pt, price: roundPrice(pt.price, decimals) };
  const s = { ...ps, price: roundPrice(ps.price, decimals) };
  if (![e.price, t.price, s.price].every((p) => Number.isFinite(p) && p > 0)) return null;
  const lot = num(d.style.lotSize, 1) > 0 ? num(d.style.lotSize, 1) : 1;
  const stats = positionStats(e.price, t.price, s.price, {
    accountSize: num(d.style.accountSize, 0),
    lotSize: lot,
    risk: num(d.style.risk, 0),
    riskUnit: d.style.riskUnit === 'currency' ? 'currency' : 'percent',
    ...(typeof d.style.wholeUnits === 'boolean' ? { wholeUnits: d.style.wholeUnits } : {}),
  });
  const units = stats.qty * lot;
  const times = d.points.map((p) => p.time).filter(Number.isFinite);
  return {
    side,
    entry: e.price,
    stop: s.price,
    target: t.price,
    quantity: Number.isFinite(units) && units > 0 ? Number(units.toPrecision(10)) : null,
    from: Math.min(...times),
    to: Math.max(...times),
  };
}

export interface PlanInput {
  side: PlanSide;
  entry: number;
  stop: number;
  target: number | null;
  quantity: number | null;
  symbol: string;
  setup: string;
  tags: readonly string[];
  noteId: string | null;
}

export type PlanResult = { ok: true; value: JournalIn } | { ok: false; reason: string };

/** The `planned` journal body, or why it is not valid (the server enforces the same). */
export function buildPlan(p: PlanInput): PlanResult {
  const symbol = p.symbol.trim().toUpperCase();
  if (!symbol) return { ok: false, reason: 'Enter a symbol' };
  if (!Number.isFinite(p.entry) || p.entry <= 0)
    return { ok: false, reason: 'Entry must be above 0' };
  if (!Number.isFinite(p.stop) || p.stop <= 0) return { ok: false, reason: 'Stop must be above 0' };
  const long = p.side === 'long';
  if (long ? p.stop >= p.entry : p.stop <= p.entry)
    return { ok: false, reason: `Stop must be ${long ? 'below' : 'above'} the entry` };
  if (p.target !== null) {
    if (!Number.isFinite(p.target) || p.target <= 0)
      return { ok: false, reason: 'Target must be above 0' };
    if (long ? p.target <= p.entry : p.target >= p.entry)
      return { ok: false, reason: `Target must be ${long ? 'above' : 'below'} the entry` };
  }
  if (p.quantity !== null && (!Number.isFinite(p.quantity) || p.quantity <= 0))
    return { ok: false, reason: 'Quantity must be above 0' };
  return {
    ok: true,
    value: {
      transactionId: null,
      symbol,
      noteId: p.noteId,
      setup: p.setup.trim() || null,
      tags: [...p.tags],
      stop: p.stop,
      rMultiple: null,
      status: 'planned',
      side: p.side,
      entry: p.entry,
      target: p.target,
      quantity: p.quantity,
    },
  };
}
