/** Strategy payoff math: P&L curves, at-expiry analysis, net Greeks (roadmap v4 D7a). */
import { bsGreeks, bsPrice, normCdf } from './bs';
import type { CurvePoint, ExpiryAnalysis, Leg, NetGreeks, PricingEnv, Strategy } from './types';

const YEAR_SEC = 365 * 86400;
/** Volatility used for an unexpired option leg without `iv`. */
export const FALLBACK_IV = 0.3;
const SLOPE_EPS = 1e-9;
const Y_EPS = 1e-9;
const DEDUPE = 1e-6;
const MAX_BREAKEVENS = 8;

const nyFmt = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/New_York',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hourCycle: 'h23',
});

/** Offset (seconds, local minus UTC) of New York at unix time `t`. */
function nyOffset(t: number): number {
  const p: Record<string, string> = {};
  for (const x of nyFmt.formatToParts(new Date(t * 1000))) p[x.type] = x.value;
  const asUtc =
    Date.UTC(
      Number(p.year),
      Number(p.month) - 1,
      Number(p.day),
      Number(p.hour),
      Number(p.minute),
      Number(p.second),
    ) / 1000;
  return asUtc - Math.floor(t);
}

const expiryCache = new Map<string, number>();

/** Unix seconds of 16:00 America/New_York on `expiry` (`YYYY-MM-DD`); NaN when malformed. Memoised. */
export function expirySec(expiry: string): number {
  const hit = expiryCache.get(expiry);
  if (hit !== undefined) return hit;
  const v = computeExpirySec(expiry);
  if (expiryCache.size > 512) expiryCache.clear();
  expiryCache.set(expiry, v);
  return v;
}

function computeExpirySec(expiry: string): number {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(expiry);
  if (!m) return NaN;
  const wall = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 16, 0, 0) / 1000;
  // Two passes settle the offset around a DST change (16:00 is never inside the gap).
  let t = wall - nyOffset(wall);
  t = wall - nyOffset(t);
  return t;
}

const isOption = (l: Leg): boolean => l.kind !== 'stock';

const legMult = (leg: Leg, multiplier: number): number => (isOption(leg) ? multiplier : 1);

/** Entry cost of a leg in currency (debit > 0, credit < 0). */
export const legCost = (leg: Leg, multiplier: number): number =>
  leg.qty * leg.premium * legMult(leg, multiplier);

const yearsTo = (leg: Leg, atSec: number): number =>
  leg.expiry ? (expirySec(leg.expiry) - atSec) / YEAR_SEC : 0;

/** Current value of a leg at underlying `price` and time `atSec`, in currency. */
export function legValueAt(
  leg: Leg,
  price: number,
  atSec: number,
  env: PricingEnv,
  multiplier: number,
): number {
  if (!isOption(leg)) return leg.qty * price;
  const K = leg.strike ?? 0;
  const T = yearsTo(leg, atSec);
  const px = bsPrice({
    S: price,
    K,
    T: Number.isFinite(T) ? T : 0,
    vol: leg.iv ?? FALLBACK_IV,
    r: env.rate,
    call: leg.kind === 'call',
  });
  return leg.qty * px * multiplier;
}

/** Strategy P&L (value minus entry cost) at `price` and time `atSec`. */
export function strategyPnl(
  strategy: Strategy,
  price: number,
  atSec: number,
  env: PricingEnv,
): number {
  let sum = 0;
  for (const leg of strategy.legs)
    sum +=
      legValueAt(leg, price, atSec, env, strategy.multiplier) - legCost(leg, strategy.multiplier);
  return sum;
}

/** `n` evenly spaced P&L points over `range`. */
export function curve(
  strategy: Strategy,
  env: PricingEnv,
  atSec: number,
  range: [number, number],
  n = 241,
): CurvePoint[] {
  const out: CurvePoint[] = [];
  const [lo, hi] = range;
  const count = Math.max(2, Math.floor(n));
  for (let i = 0; i < count; i++) {
    const x = lo + ((hi - lo) * i) / (count - 1);
    out.push({ x, y: strategyPnl(strategy, x, atSec, env) });
  }
  return out;
}

/** Earliest option expiry (`YYYY-MM-DD`), or null without option legs. */
export function firstExpiry(strategy: Strategy): string | null {
  let best: string | null = null;
  for (const l of strategy.legs)
    if (isOption(l) && l.expiry && (best === null || l.expiry < best)) best = l.expiry;
  return best;
}

const optionExpiries = (strategy: Strategy): Set<string> =>
  new Set(strategy.legs.filter((l) => isOption(l) && l.expiry).map((l) => l.expiry as string));

/** Net entry cost in currency (debit > 0, credit < 0). */
export const netCost = (strategy: Strategy): number =>
  strategy.legs.reduce((s, l) => s + legCost(l, strategy.multiplier), 0);

function addUnique(xs: number[], x: number): void {
  if (!xs.some((v) => Math.abs(v - x) < DEDUPE)) xs.push(x);
}

/** Exact analysis of a piecewise-linear P&L given its kinks (ascending, from 0) and the slope past the last. */
function exactAnalysis(xs: number[], ys: number[], tailSlope: number): ExpiryAnalysis {
  const slope = Math.abs(tailSlope) < SLOPE_EPS ? 0 : tailSlope;
  let maxP: number | 'unlimited' = Math.max(0, ...ys);
  let maxL: number | 'unlimited' = Math.max(0, -Math.min(...ys));
  if (slope > 0) maxP = 'unlimited';
  if (slope < 0) maxL = 'unlimited';
  const be: number[] = [];
  const last = xs.length - 1;
  for (let i = 0; i <= last; i++) {
    if (Math.abs(ys[i]!) < Y_EPS) addUnique(be, xs[i]!);
    if (i < last) {
      const a = ys[i]!;
      const b = ys[i + 1]!;
      if (Math.abs(a) >= Y_EPS && Math.abs(b) >= Y_EPS && a * b < 0)
        addUnique(be, xs[i]! + ((xs[i + 1]! - xs[i]!) * -a) / (b - a));
    }
  }
  const yl = ys[last]!;
  if (slope !== 0 && Math.abs(yl) >= Y_EPS && yl * slope < 0) addUnique(be, xs[last]! - yl / slope);
  be.sort((p, q) => p - q);
  // A flat segment lying on zero reports both its endpoints; a tail lying on zero reports its start.
  return { maxProfit: maxP, maxLoss: maxL, breakevens: be, approx: false };
}

function numericAnalysis(strategy: Strategy, env: PricingEnv, atSec: number): ExpiryAnalysis {
  const strikes = strategy.legs.map((l) => l.strike ?? 0);
  const top = Math.max(4 * env.spot, 2 * Math.max(0, ...strikes));
  const n = 2001;
  const xs: number[] = [];
  const ys: number[] = [];
  for (let i = 0; i < n; i++) {
    const x = (top * i) / (n - 1);
    xs.push(x);
    ys.push(strategyPnl(strategy, x, atSec, env));
  }
  const edge = (ys[n - 1]! - ys[n - 2]!) / (xs[n - 1]! - xs[n - 2]!);
  const be: number[] = [];
  for (let i = 0; i < n; i++) {
    if (Math.abs(ys[i]!) < Y_EPS) {
      // A run of zeros contributes its two endpoints only.
      let j = i;
      while (j + 1 < n && Math.abs(ys[j + 1]!) < Y_EPS) j++;
      addUnique(be, xs[i]!);
      addUnique(be, xs[j]!);
      i = j;
      continue;
    }
    if (i < n - 1) {
      const a = ys[i]!;
      const b = ys[i + 1]!;
      if (Math.abs(b) >= Y_EPS && a * b < 0)
        addUnique(be, xs[i]! + ((xs[i + 1]! - xs[i]!) * -a) / (b - a));
    }
  }
  be.sort((p, q) => p - q);
  return {
    maxProfit: edge > 1e-6 ? 'unlimited' : Math.max(0, ...ys),
    maxLoss: edge < -1e-6 ? 'unlimited' : Math.max(0, -Math.min(...ys)),
    breakevens: be.slice(0, MAX_BREAKEVENS),
    approx: true,
  };
}

/**
 * P&L at the first expiry (at `env.now` for a stock-only strategy). Single-expiry (+ stock)
 * strategies are exact from the kinks and the end slope; a flat segment on zero yields both of its
 * endpoints as breakevens. Multi-expiry strategies are numeric over 0 … 4 x spot (`approx`).
 */
export function expiryAnalysis(strategy: Strategy, env: PricingEnv): ExpiryAnalysis {
  if (strategy.legs.length === 0)
    return { maxProfit: 0, maxLoss: 0, breakevens: [], approx: false };
  const first = firstExpiry(strategy);
  const atSec = first ? expirySec(first) : env.now;
  if (optionExpiries(strategy).size > 1) return numericAnalysis(strategy, env, atSec);
  const m = strategy.multiplier;
  const ks = [
    ...new Set(
      strategy.legs
        .filter((l) => isOption(l) && l.strike !== undefined)
        .map((l) => l.strike as number),
    ),
  ]
    .filter((k) => k > 0)
    .sort((a, b) => a - b);
  const xs = [0, ...ks];
  const ys = xs.map((x) => strategyPnl(strategy, x, atSec, env));
  let tail = 0;
  for (const l of strategy.legs) {
    if (l.kind === 'stock') tail += l.qty;
    else if (l.kind === 'call') tail += l.qty * m;
  }
  return exactAnalysis(xs, ys, tail);
}

/** Sum of per-leg Greeks x qty x multiplier at `env.now` (stock delta = qty). */
export function netGreeks(strategy: Strategy, env: PricingEnv): NetGreeks {
  const out: NetGreeks = { delta: 0, gamma: 0, theta: 0, vega: 0 };
  for (const l of strategy.legs) {
    if (!isOption(l)) {
      out.delta += l.qty;
      continue;
    }
    const T = yearsTo(l, env.now);
    const g = bsGreeks({
      S: env.spot,
      K: l.strike ?? 0,
      T: Number.isFinite(T) ? T : 0,
      vol: l.iv ?? FALLBACK_IV,
      r: env.rate,
      call: l.kind === 'call',
    });
    const k = l.qty * strategy.multiplier;
    out.delta += g.delta * k;
    out.gamma += g.gamma * k;
    out.theta += g.theta * k;
    out.vega += g.vega * k;
  }
  return out;
}

/**
 * Approximate probability of P&L > 0 at the first expiry: lognormal price with volatility `vol`
 * and drift = rate, integrated over cells of +-6 sigma. Null without options or a usable vol.
 */
export function probProfit(strategy: Strategy, env: PricingEnv, vol: number): number | null {
  const first = firstExpiry(strategy);
  if (!first || !(env.spot > 0) || !Number.isFinite(vol) || vol <= 0) return null;
  const atSec = expirySec(first);
  const T = (atSec - env.now) / YEAR_SEC;
  if (!Number.isFinite(T)) return null;
  if (T <= 0) return strategyPnl(strategy, env.spot, atSec, env) > 0 ? 1 : 0;
  const sd = vol * Math.sqrt(T);
  const mu = Math.log(env.spot) + (env.rate - 0.5 * vol * vol) * T;
  const n = 4000;
  const zLo = -6;
  const zHi = 6;
  let p = 0;
  let prev = normCdf(zLo);
  for (let i = 0; i < n; i++) {
    const z0 = zLo + ((zHi - zLo) * i) / n;
    const z1 = zLo + ((zHi - zLo) * (i + 1)) / n;
    const cur = normCdf(z1);
    const price = Math.exp(mu + (sd * (z0 + z1)) / 2);
    if (strategyPnl(strategy, price, atSec, env) > 0) p += cur - prev;
    prev = cur;
  }
  return Math.min(1, Math.max(0, p));
}

/** Chart x-range: spot +- max(3 x expected move, 15%), widened to the strikes plus 15% of their span; lo >= 0. */
export function priceRange(
  strategy: Strategy,
  env: PricingEnv,
  expectedMove?: number | null,
): [number, number] {
  const spot = env.spot > 0 ? env.spot : 1;
  const half = Math.max(3 * (expectedMove && expectedMove > 0 ? expectedMove : 0), 0.15 * spot);
  let lo = spot - half;
  let hi = spot + half;
  const ks = strategy.legs
    .filter((l) => isOption(l) && l.strike !== undefined)
    .map((l) => l.strike as number);
  if (ks.length > 0) {
    const kLo = Math.min(...ks, spot);
    const kHi = Math.max(...ks, spot);
    const pad = 0.15 * (kHi - kLo);
    lo = Math.min(lo, kLo - pad);
    hi = Math.max(hi, kHi + pad);
  }
  lo = Math.max(0, lo);
  if (hi <= lo) hi = lo + 1;
  return [lo, hi];
}
