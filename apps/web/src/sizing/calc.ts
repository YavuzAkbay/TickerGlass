import { positionStats } from '@tickerglass/engine';
import type { RiskUnit } from './prefs';

export interface SizeInput {
  entry: number;
  stop: number;
  /** Optional target for the profit and risk/reward lines. */
  target?: number | null;
  account: number;
  risk: number;
  riskUnit: RiskUnit;
  lotSize: number;
  wholeUnits: boolean;
}

export interface SizeResult {
  side: 'long' | 'short';
  qty: number;
  riskAmount: number;
  positionValue: number;
  /** Position value as a share of the account, percent. */
  accountPercent: number;
  /** Money lost at the stop. */
  lossAmount: number;
  /** A target was given on the loss side of entry: ignored (no profit or R:R). */
  targetIgnored: boolean;
  /** Only with a valid target. */
  profitAmount: number | null;
  riskReward: number | null;
  /** The position costs more than the account (needs margin). */
  needsMargin: boolean;
}

export type SizeOutcome = { ok: true; result: SizeResult } | { ok: false; reason: string };

const positive = (v: number) => Number.isFinite(v) && v > 0;

/** Size a position from its levels and the risk budget; `ok: false` says what is missing. */
export function sizePosition(i: SizeInput): SizeOutcome {
  if (!positive(i.entry)) return { ok: false, reason: 'Enter an entry price.' };
  if (!positive(i.stop)) return { ok: false, reason: 'Enter a stop price.' };
  if (i.entry === i.stop) return { ok: false, reason: 'Stop must differ from entry.' };
  if (!positive(i.account)) return { ok: false, reason: 'Account size must be above zero.' };
  if (!Number.isFinite(i.risk) || i.risk < 0) return { ok: false, reason: 'Enter a risk amount.' };
  if (!positive(i.lotSize)) return { ok: false, reason: 'Lot size must be above zero.' };
  const side = i.stop < i.entry ? 'long' : 'short';
  const given = i.target != null && positive(i.target) && i.target !== i.entry;
  // A target only counts on the profit side: above entry for a long, below it for a short.
  const hasTarget = given && i.target! > i.entry === i.stop < i.entry;
  const st = positionStats(i.entry, hasTarget ? i.target! : i.entry, i.stop, {
    accountSize: i.account,
    lotSize: i.lotSize,
    risk: i.risk,
    riskUnit: i.riskUnit,
    wholeUnits: i.wholeUnits,
  });
  return {
    ok: true,
    result: {
      side,
      qty: st.qty,
      riskAmount: st.riskAmount,
      positionValue: st.positionValue,
      accountPercent: st.accountPercent,
      lossAmount: st.lossAmount,
      targetIgnored: given && !hasTarget,
      profitAmount: hasTarget ? st.profitAmount : null,
      riskReward: hasTarget ? st.riskReward : null,
      needsMargin: st.positionValue > i.account,
    },
  };
}
