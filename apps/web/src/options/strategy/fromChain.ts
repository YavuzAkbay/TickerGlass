/** Chain cell → strategy leg (roadmap v4 D7a). */
import type { OptionContract } from '../api';
import { MIN_IV } from '../chain';
import { useStrategies } from './store';
import type { Leg } from './types';

export type QuoteSide = 'bid' | 'ask';

/** The quote a cell would trade at: bid and ask must be positive. */
export function quoteOf(c: OptionContract | null, side: QuoteSide): number | null {
  const v = c?.[side];
  return typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : null;
}

/** A bid cell sells one contract at the bid, an ask cell buys one at the ask; null without a quote. */
export function legFromCell(
  kind: 'call' | 'put',
  c: OptionContract | null,
  side: QuoteSide,
  expiry: string | null,
): Omit<Leg, 'id'> | null {
  const premium = quoteOf(c, side);
  if (premium === null || !expiry || !c || c.strike === null) return null;
  const leg: Omit<Leg, 'id'> = {
    kind,
    qty: side === 'bid' ? -1 : 1,
    strike: c.strike,
    expiry,
    premium,
  };
  if (c.iv !== null && c.iv >= MIN_IV) leg.iv = c.iv;
  return leg;
}

/**
 * Add a picked quote to the symbol's strategy: picking the same contract on the same side again
 * raises its quantity (the entry price stays). Null at the leg cap.
 */
export function addPick(symbol: string, leg: Omit<Leg, 'id'>): Leg | null {
  const store = useStrategies.getState();
  const same = store.drafts[symbol.toUpperCase()]?.legs.find(
    (l) =>
      l.kind === leg.kind &&
      l.strike === leg.strike &&
      l.expiry === leg.expiry &&
      Math.sign(l.qty) === Math.sign(leg.qty),
  );
  if (!same) return store.addLeg(symbol, leg);
  const qty = same.qty + leg.qty;
  store.updateLeg(symbol, same.id, { qty });
  return { ...same, qty };
}
