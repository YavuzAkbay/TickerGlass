/** Prices of chain contracts, as the builder fills them into legs. */
import { isNum } from '../../sidebar/format';
import type { OptionContract, OptionsResponse } from '../api';
import type { LegPatch } from './store';
import type { Leg } from './types';

/** Mid of a contract; falls back to the last trade; null without either. */
export function midOf(c: OptionContract | undefined | null): number | null {
  if (!c) return null;
  const pos = (v: number | null): v is number => isNum(v) && v > 0;
  if (pos(c.bid) && pos(c.ask)) return (c.bid + c.ask) / 2;
  return pos(c.last) ? c.last : null;
}

/** Premium and iv of a contract; without a quote the premium is 0 (marked "no quote") and the iv is cleared. */
export function quotePatch(c: OptionContract | undefined | null): LegPatch {
  const m = midOf(c);
  return {
    premium: m ?? 0,
    iv: m !== null && c && c.iv !== null && c.iv > 0 ? c.iv : undefined,
  };
}

export const contractOf = (
  chain: OptionsResponse | undefined,
  leg: Pick<Leg, 'kind' | 'strike'>,
): OptionContract | undefined =>
  (leg.kind === 'call' ? chain?.calls : chain?.puts)?.find((c) => c.strike === leg.strike);
