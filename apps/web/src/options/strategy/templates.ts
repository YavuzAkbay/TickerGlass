/** Strategy templates built from an option chain (roadmap v4 D7a). */
import type { OptionContract, OptionsResponse } from '../api';
import { nearestStrikeIndex } from '../chain';
import { bsPrice } from './bs';
import { DEFAULT_RATE, type Leg } from './types';
import { expirySec } from './payoff';

export interface TemplateInfo {
  id: string;
  /** English label; the UI translates by id. */
  label: string;
  /** Needs the next expiry's chain (disabled without one). */
  needsFarChain?: boolean;
}

export const TEMPLATES: TemplateInfo[] = [
  { id: 'long_call', label: 'Long call' },
  { id: 'long_put', label: 'Long put' },
  { id: 'covered_call', label: 'Covered call' },
  { id: 'protective_put', label: 'Protective put' },
  { id: 'bull_call_spread', label: 'Bull call spread' },
  { id: 'bear_put_spread', label: 'Bear put spread' },
  { id: 'bull_put_spread', label: 'Bull put spread' },
  { id: 'bear_call_spread', label: 'Bear call spread' },
  { id: 'long_straddle', label: 'Long straddle' },
  { id: 'long_strangle', label: 'Long strangle' },
  { id: 'short_strangle', label: 'Short strangle' },
  { id: 'iron_condor', label: 'Iron condor' },
  { id: 'iron_butterfly', label: 'Iron butterfly' },
  { id: 'long_call_butterfly', label: 'Long call butterfly' },
  { id: 'calendar_call_spread', label: 'Calendar call spread', needsFarChain: true },
];

export interface TemplateOptions {
  qty: number;
  /** Strike steps between legs. */
  width: number;
  farChain?: OptionsResponse | null;
  /** Shares per contract for the stock leg of covered call / protective put (default 100). */
  multiplier?: number;
  newId?: () => string;
}

const pos = (v: number | null | undefined): v is number =>
  typeof v === 'number' && Number.isFinite(v) && v > 0;

let counter = 0;
const defaultId = (): string => `leg-${Date.now().toString(36)}-${(counter++).toString(36)}`;

/** Sorted distinct strikes of the chain. */
export function chainStrikes(chain: OptionsResponse): number[] {
  const s = new Set<number>();
  for (const c of [...chain.calls, ...chain.puts])
    if (typeof c.strike === 'number' && Number.isFinite(c.strike)) s.add(c.strike);
  return [...s].sort((a, b) => a - b);
}

type Kind = 'call' | 'put';
type Side = readonly OptionContract[];

const sideOf = (chain: OptionsResponse, kind: Kind): Side =>
  kind === 'call' ? chain.calls : chain.puts;

const strikesOf = (side: Side): number[] =>
  [
    ...new Set(
      side
        .map((c) => c.strike)
        .filter((k): k is number => typeof k === 'number' && Number.isFinite(k)),
    ),
  ].sort((a, b) => a - b);

/** Implied volatility of the contract at `strike`, else of the nearest strike on that side that has one. */
function ivNear(side: Side, strike: number): number | undefined {
  let best: OptionContract | undefined;
  for (const c of side) {
    if (!pos(c.iv) || typeof c.strike !== 'number') continue;
    if (c.strike === strike) return c.iv;
    if (!best || Math.abs(c.strike - strike) < Math.abs((best.strike as number) - strike)) best = c;
  }
  return best?.iv ?? undefined;
}

/**
 * Entry premium: mid when bid and ask > 0, else last, else Black-Scholes from the iv (`ivFallback`
 * when the contract has none), else 0.
 */
export function premiumOf(
  c: OptionContract | undefined,
  chain: OptionsResponse,
  call: boolean,
  strike: number,
  ivFallback?: number,
): number {
  if (c && pos(c.bid) && pos(c.ask)) return (c.bid + c.ask) / 2;
  if (c && pos(c.last)) return c.last;
  const iv = c && pos(c.iv) ? c.iv : ivFallback;
  if (pos(iv) && pos(chain.spot) && chain.expiry) {
    const T = (expirySec(chain.expiry) - Date.now() / 1000) / (365 * 86400);
    return bsPrice({ S: chain.spot, K: strike, T, vol: iv, r: DEFAULT_RATE, call });
  }
  return 0;
}

/** One option leg of a template: strike offset in steps from the ATM strike, side and sign x qty. */
interface Slot {
  kind: Kind;
  off: number;
  mult: number;
  far?: boolean;
}

/** Template legs (offsets in width units); `stock` adds a leading shares leg. */
function layout(id: string): { stock: boolean; slots: Slot[] } | null {
  const c = (off: number, mult: number): Slot => ({ kind: 'call', off, mult });
  const p = (off: number, mult: number): Slot => ({ kind: 'put', off, mult });
  switch (id) {
    case 'long_call':
      return { stock: false, slots: [c(0, 1)] };
    case 'long_put':
      return { stock: false, slots: [p(0, 1)] };
    case 'covered_call':
      return { stock: true, slots: [c(1, -1)] };
    case 'protective_put':
      return { stock: true, slots: [p(-1, 1)] };
    case 'bull_call_spread':
      return { stock: false, slots: [c(0, 1), c(1, -1)] };
    case 'bear_put_spread':
      return { stock: false, slots: [p(0, 1), p(-1, -1)] };
    case 'bull_put_spread':
      return { stock: false, slots: [p(0, -1), p(-1, 1)] };
    case 'bear_call_spread':
      return { stock: false, slots: [c(0, -1), c(1, 1)] };
    case 'long_straddle':
      return { stock: false, slots: [c(0, 1), p(0, 1)] };
    case 'long_strangle':
      return { stock: false, slots: [c(1, 1), p(-1, 1)] };
    case 'short_strangle':
      return { stock: false, slots: [c(1, -1), p(-1, -1)] };
    case 'iron_condor':
      return { stock: false, slots: [p(-2, 1), p(-1, -1), c(1, -1), c(2, 1)] };
    case 'iron_butterfly':
      return { stock: false, slots: [p(-1, 1), p(0, -1), c(0, -1), c(1, 1)] };
    case 'long_call_butterfly':
      return { stock: false, slots: [c(-1, 1), c(0, -2), c(1, 1)] };
    case 'calendar_call_spread':
      return { stock: false, slots: [c(0, -1), { kind: 'call', off: 0, mult: 1, far: true }] };
    default:
      return null;
  }
}

/**
 * Legs of template `id` around the strike nearest the spot. Strikes come from the sides the
 * template uses (the intersection for mixed ones) and the ATM index shifts inward so every leg
 * gets its own strike; `[]` when the chain is too short, has no expiry or the template needs a
 * `farChain` it lacks.
 */
export function buildTemplate(id: string, chain: OptionsResponse, opts: TemplateOptions): Leg[] {
  const lay = layout(id);
  if (!lay || !chain.expiry) return [];
  const far = opts.farChain ?? null;
  if (lay.slots.some((s) => s.far) && (!far || !far.expiry)) return [];
  const newId = opts.newId ?? defaultId;
  const w = Math.max(1, Math.round(opts.width));
  const q = opts.qty;
  const stockQty = Math.max(1, Math.round(opts.multiplier ?? 100)) * q;

  const kinds = new Set(lay.slots.map((s) => s.kind));
  let strikes: number[] | null = null;
  for (const k of kinds) {
    const ks = strikesOf(sideOf(chain, k));
    strikes = strikes ? strikes.filter((x) => ks.includes(x)) : ks;
  }
  if (!strikes || strikes.length === 0) return [];
  const offs = lay.slots.map((s) => s.off * w);
  const lo = Math.min(0, ...offs);
  const hi = Math.max(0, ...offs);
  if (hi - lo >= strikes.length) return [];
  let a = nearestStrikeIndex(strikes, chain.spot ?? chain.summary.atmStrike);
  if (a < 0) return [];
  a = Math.min(strikes.length - 1 - hi, Math.max(-lo, a));

  const legs: Leg[] = [];
  if (lay.stock) legs.push({ id: newId(), kind: 'stock', qty: stockQty, premium: chain.spot ?? 0 });
  for (const s of lay.slots) {
    const src = s.far ? (far as OptionsResponse) : chain;
    const side = sideOf(src, s.kind);
    let strike = strikes[a + s.off * w]!;
    if (s.far) {
      const fs = strikesOf(side);
      const fi = nearestStrikeIndex(fs, strike);
      if (fi < 0) return [];
      strike = fs[fi]!;
    }
    const c = side.find((x) => x.strike === strike);
    const iv = ivNear(side, strike);
    const leg: Leg = {
      id: newId(),
      kind: s.kind,
      qty: s.mult * q,
      strike,
      expiry: src.expiry as string,
      premium: premiumOf(c, src, s.kind === 'call', strike, iv),
    };
    if (iv !== undefined) leg.iv = iv;
    legs.push(leg);
  }
  return legs;
}
