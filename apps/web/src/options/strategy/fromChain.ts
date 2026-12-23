/** Chain cell → strategy leg (roadmap v4 D7a). */
import type { OptionContract } from '../api';
import { MIN_IV } from '../chain';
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
