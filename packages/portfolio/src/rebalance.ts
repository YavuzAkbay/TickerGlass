/**
 * Rebalancing: the buy/sell list that restores target weights. Pure, no DOM.
 *
 * Everything is in the base currency. A target weight is a percent of the pro-forma total
 * (positions + cash + the new deposit); the cash target is implicit, 100 - sum(weights). Weights
 * and drift are expressed against that same total, so a deposit shows up as cash being underweight.
 */

export type RebalanceLevel = 'holding' | 'sector';
export type RebalanceMode = 'full' | 'cash';

export interface RebalanceHolding {
  symbol: string;
  /** Sector (or any group) the symbol belongs to; the line key at sector level. */
  group: string;
  /** Market value in the base currency; null when the price or the FX rate is missing. */
  value: number | null;
  /** One share in the base currency (last x live FX); null when unknown. */
  price: number | null;
  quantity: number;
  /** Crypto and the like: always traded in fractions, whatever the global setting. */
  fractional: boolean;
}

export interface RebalanceInput {
  level: RebalanceLevel;
  /** key (symbol or group) -> percent. */
  weights: Readonly<Record<string, number>>;
  /** Percentage points: a line whose drift is within it is listed but not traded. */
  bandPct: number;
  mode: RebalanceMode;
  /** Cash in the base currency (all currencies converted). */
  cash: number;
  /** New money to invest (0 when none). */
  deposit: number;
  holdings: readonly RebalanceHolding[];
  /** Allow fractional shares for every holding (otherwise whole shares). */
  fractional: boolean;
}

export type LineStatus = 'buy' | 'sell' | 'hold' | 'band' | 'nothing' | 'unpriced';

export interface RebalanceTrade {
  symbol: string;
  side: 'buy' | 'sell';
  /** Base-currency value of the rounded trade (shares x price); the planned amount when unpriced. */
  amount: number;
  /** Null when the symbol is not held (no price to size it). */
  shares: number | null;
  price: number | null;
}

export interface RebalanceLine {
  key: string;
  /** Symbols currently held under this key. */
  symbols: string[];
  current: number;
  /** Percent of the pro-forma total. */
  currentPct: number;
  /** 0 for an untargeted key. */
  targetPct: number;
  /** currentPct - targetPct (percentage points). */
  driftPct: number;
  /** Planned signed trade value before rounding (0 when held, in band or nothing to buy). */
  planned: number;
  status: LineStatus;
  /** True when the key has a target. */
  targeted: boolean;
  trades: RebalanceTrade[];
}

export interface RebalanceResult {
  /** Positions + cash + deposit. */
  total: number;
  positions: number;
  cash: number;
  deposit: number;
  cashTargetPct: number;
  cashTarget: number;
  /** Cash-only mode: money available to spend (cash + deposit - cash target), floored at 0. */
  investable: number;
  lines: RebalanceLine[];
  trades: RebalanceTrade[];
  /** Cash after the trades, counting the unsized ones (targets with no price) at their amount. */
  cashAfter: number;
  /** Buy amount of targets that could not be sized (not held, no price); part of the cash spent. */
  unsizedBuys: number;
  /** cashAfter minus what the unrounded plan leaves; the effect of share rounding. */
  roundingLeftover: number;
  /**
   * Holdings without a price or FX rate: left out of the totals, their lines are not traded and,
   * while there are any, nothing is sold.
   */
  unpriced: string[];
}

const EPS = 1e-9;
const FRACTION_DECIMALS = 1e6;

const finite = (n: number | null | undefined): n is number =>
  typeof n === 'number' && Number.isFinite(n);

/** Share count for a planned base-currency amount; buys round down, sells round up (capped). */
function sizeShares(
  side: 'buy' | 'sell',
  amount: number,
  h: RebalanceHolding,
  fractional: boolean,
): number {
  const price = h.price as number;
  const raw = amount / price;
  if (side === 'sell' && raw >= h.quantity - EPS) return h.quantity;
  let n: number;
  if (fractional || h.fractional) {
    n =
      side === 'buy'
        ? Math.floor(raw * FRACTION_DECIMALS + EPS) / FRACTION_DECIMALS
        : Math.ceil(raw * FRACTION_DECIMALS - EPS) / FRACTION_DECIMALS;
  } else {
    n = side === 'buy' ? Math.floor(raw + EPS) : Math.ceil(raw - EPS);
  }
  return side === 'sell' ? Math.min(n, h.quantity) : n;
}

export function rebalance(input: RebalanceInput): RebalanceResult {
  const { level, weights, bandPct, mode } = input;
  const cash = finite(input.cash) ? input.cash : 0;
  const deposit = finite(input.deposit) && input.deposit > 0 ? input.deposit : 0;
  const unpriced: string[] = [];
  const priced: (RebalanceHolding & { value: number })[] = [];
  for (const h of input.holdings) {
    if (h.quantity <= 0) continue; // shorts and closed positions are not rebalanced
    if (!finite(h.value)) unpriced.push(h.symbol);
    else priced.push({ ...h, value: h.value });
  }
  const keyOf = (h: RebalanceHolding) => (level === 'holding' ? h.symbol : h.group);
  // Keys holding something of unknown value: held, but by how much is unknown.
  const blocked = new Set(input.holdings.filter((h) => unpriced.includes(h.symbol)).map(keyOf));
  // An unknown value also makes `total` a lower bound. A buy sized on it can only fall short of
  // the target, a sell could be far too large: plan buys from the spare cash only.
  const buyOnly = mode === 'cash' || unpriced.length > 0;

  const byKey = new Map<string, (RebalanceHolding & { value: number })[]>();
  for (const h of priced) {
    const k = keyOf(h);
    const list = byKey.get(k);
    if (list) list.push(h);
    else byKey.set(k, [h]);
  }
  const weightSum = Object.values(weights).reduce((a, w) => a + (finite(w) ? w : 0), 0);
  const cashTargetPct = Math.max(0, 100 - weightSum);
  const positions = priced.reduce((a, h) => a + h.value, 0);
  const total = positions + cash + deposit;
  const cashTarget = (total * cashTargetPct) / 100;
  const cashPool = cash + deposit;
  const investable = Math.max(0, cashPool - cashTarget);

  const keys = [...new Set([...byKey.keys(), ...Object.keys(weights)])];
  const empty = total <= EPS;
  const lines: RebalanceLine[] = keys.map((key) => {
    const hs = byKey.get(key) ?? [];
    const current = hs.reduce((a, h) => a + h.value, 0);
    const targeted = Object.hasOwn(weights, key);
    const targetPct = targeted ? (weights[key] as number) : 0;
    const currentPct = empty ? 0 : (current / total) * 100;
    const driftPct = currentPct - targetPct;
    return {
      key,
      symbols: hs.map((h) => h.symbol),
      current,
      currentPct,
      targetPct,
      driftPct,
      planned: 0,
      status: (blocked.has(key) ? 'unpriced' : 'hold') as LineStatus,
      targeted,
      trades: [],
    };
  });

  // A key that has nothing to buy into: a sector with no holding. Holding-level keys that are not
  // held can still be bought (amount only, no share count).
  const unbuyable = (l: RebalanceLine) => level === 'sector' && l.symbols.length === 0;

  if (!empty) {
    for (const l of lines) {
      const targetValue = (total * l.targetPct) / 100;
      const delta = targetValue - l.current;
      const inBand = Math.abs(l.driftPct) <= bandPct + EPS;
      if (blocked.has(l.key)) l.status = 'unpriced';
      else if (Math.abs(delta) <= EPS) l.status = 'hold';
      else if (inBand) l.status = 'band';
      else if (delta > 0 && unbuyable(l)) l.status = 'nothing';
      else if (buyOnly && delta < 0) l.status = mode === 'cash' ? 'hold' : 'unpriced';
      else {
        l.planned = delta;
        l.status = delta > 0 ? 'buy' : 'sell';
      }
    }
    if (buyOnly) {
      // Spend the investable cash on the underweight lines in proportion to their shortfall,
      // never past a target.
      const buys = lines.filter((l) => l.status === 'buy');
      const shortfall = buys.reduce((a, l) => a + l.planned, 0);
      if (investable <= EPS || shortfall <= EPS) {
        for (const l of buys) {
          l.planned = 0;
          l.status = mode === 'cash' ? 'hold' : 'unpriced';
        }
      } else if (shortfall > investable) {
        const f = investable / shortfall;
        for (const l of buys) l.planned *= f;
      }
    }
  }

  // Sizing: split each line's planned amount over its holdings by current value.
  let planned = 0; // what the unrounded plan moves (sells positive)
  let unsizedBuys = 0;
  let unsizedSells = 0;
  let spent = 0;
  let received = 0;
  for (const l of lines) {
    if (l.status !== 'buy' && l.status !== 'sell') continue;
    const side = l.status;
    const amount = Math.abs(l.planned);
    const hs = byKey.get(l.key) ?? [];
    if (hs.length === 0) {
      l.trades.push({ symbol: l.key, side, amount, shares: null, price: null });
      planned += side === 'sell' ? amount : -amount;
      if (side === 'buy') unsizedBuys += amount;
      else unsizedSells += amount;
      continue;
    }
    const lineValue = hs.reduce((a, h) => a + h.value, 0);
    for (const h of hs) {
      const share = lineValue > EPS ? h.value / lineValue : 1 / hs.length;
      const part = level === 'holding' ? amount : amount * share;
      if (!finite(h.price) || h.price <= 0) {
        l.trades.push({ symbol: h.symbol, side, amount: part, shares: null, price: null });
        planned += side === 'sell' ? part : -part;
        if (side === 'buy') unsizedBuys += part;
        else unsizedSells += part;
        continue;
      }
      planned += side === 'sell' ? part : -part;
      const shares = sizeShares(side, part, h, input.fractional);
      if (shares <= 0) continue;
      const value = shares * h.price;
      l.trades.push({ symbol: h.symbol, side, amount: value, shares, price: h.price });
      if (side === 'sell') received += value;
      else spent += value;
    }
  }
  const cashAfter = cashPool + received - spent - unsizedBuys + unsizedSells;
  const roundingLeftover = cashAfter - (cashPool + planned);

  lines.sort((a, b) => b.current - a.current || a.key.localeCompare(b.key));
  return {
    total,
    positions,
    cash,
    deposit,
    cashTargetPct,
    cashTarget,
    investable: mode === 'cash' ? investable : 0,
    lines,
    trades: lines.flatMap((l) => l.trades),
    cashAfter,
    unsizedBuys,
    roundingLeftover,
    unpriced,
  };
}
