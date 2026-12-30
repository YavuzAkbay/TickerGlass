/** Each holding against the saved rebalance targets, read from the existing rebalance plan. */
import { rebalance, type RebalanceResult, type Valuation } from '@tickerglass/portfolio';
import type { RebalanceTrade } from '@tickerglass/portfolio';
import { useMemo } from 'react';
import type { Portfolio } from '../api/portfolio';
import type { Classify } from './allocation';
import { cashInBase, rebalanceHoldings } from './rebalanceInputs';
import { openComposer, type RebalanceMode } from './store';

export type PlanNote = 'onTarget' | 'inBand' | 'noSells' | 'tooSmall' | 'unpriced';

export interface HoldingPlan {
  /** Share of the whole portfolio, cash included, and its target; null with sector targets. */
  weight: number | null;
  target: number | null;
  trade: RebalanceTrade | null;
  /** Why there is no trade. */
  note: PlanNote | null;
}

/** By symbol. A symbol held in two currencies has its trades added up. */
export function holdingPlans(
  result: RebalanceResult,
  level: 'holding' | 'sector',
  mode: RebalanceMode,
): Map<string, HoldingPlan> {
  const out = new Map<string, HoldingPlan>();
  for (const line of result.lines) {
    for (const symbol of new Set(line.symbols)) {
      const own = line.trades.filter((t) => t.symbol === symbol);
      const first = own[0];
      const trade: RebalanceTrade | null = first
        ? {
            ...first,
            amount: own.reduce((a, t) => a + t.amount, 0),
            shares: own.some((t) => t.shares === null)
              ? null
              : own.reduce((a, t) => a + (t.shares ?? 0), 0),
          }
        : null;
      let note: PlanNote | null = null;
      if (!trade)
        note =
          line.status === 'band'
            ? 'inBand'
            : line.status === 'hold'
              ? mode === 'cash' && line.driftPct > 0.05
                ? 'noSells'
                : 'onTarget'
              : line.status === 'unpriced'
                ? 'unpriced'
                : 'tooSmall';
      out.set(symbol, {
        weight: level === 'holding' ? line.currentPct : null,
        target: level === 'holding' ? line.targetPct : null,
        trade,
        note,
      });
    }
  }
  return out;
}

/** The plan of the saved targets in the user's rebalance mode, without a new deposit. */
export function useTargetPlan(
  portfolio: Portfolio | null,
  valuation: Valuation,
  classify: Classify,
  mode: RebalanceMode,
  fractional: boolean,
): RebalanceResult | null {
  const targets = portfolio?.targets ?? null;
  return useMemo(() => {
    if (!targets || Object.keys(targets.weights).length === 0) return null;
    const result = rebalance({
      level: targets.level,
      weights: targets.weights,
      bandPct: targets.bandPct,
      mode,
      cash: cashInBase(valuation.cash),
      deposit: 0,
      holdings: rebalanceHoldings(valuation.rows, classify),
      fractional,
    });
    return result.total > 0 ? result : null;
  }, [targets, valuation.rows, valuation.cash, classify, mode, fractional]);
}

/** The transaction form filled with a planned trade; nothing is saved. */
export function draftTrade(tr: RebalanceTrade, rows: Valuation['rows']): void {
  const row = rows.find((r) => r.symbol === tr.symbol);
  openComposer(tr.side, {
    symbol: tr.symbol,
    ...(tr.shares !== null ? { quantity: String(tr.shares) } : {}),
    ...(row?.last != null ? { price: String(row.last), currency: row.currency } : {}),
  });
}
