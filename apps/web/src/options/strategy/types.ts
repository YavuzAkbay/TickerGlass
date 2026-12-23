/**
 * Options strategy builder: shared types (roadmap v4 D7a).
 *
 * Contract between the pure math (`bs.ts`, `payoff.ts`, `templates.ts`) and the UI (`store.ts`,
 * `Builder.tsx`, `PayoffChart.tsx`). Change both sides together.
 */

export type LegKind = 'call' | 'put' | 'stock';

/** One leg of a strategy. */
export interface Leg {
  id: string;
  kind: LegKind;
  /** Signed: positive = long (bought), negative = short (sold). Contracts for options, shares for stock. */
  qty: number;
  /** Options only. */
  strike?: number;
  /** Options only, `YYYY-MM-DD`; the option expires at 16:00 America/New_York that day. */
  expiry?: string;
  /** Entry price per share / per underlying unit (not per contract), ≥ 0. */
  premium: number;
  /** Options only: implied volatility as a fraction (0.25 is 25%). */
  iv?: number;
}

export interface Strategy {
  id: string;
  name: string;
  symbol: string;
  legs: Leg[];
  /** Shares per option contract (default 100). Stock legs always use 1. */
  multiplier: number;
  createdAt: number;
  updatedAt: number;
}

export interface PricingEnv {
  spot: number;
  /** Risk-free rate as a fraction (default 0.04). */
  rate: number;
  /** Valuation time, unix seconds. */
  now: number;
}

export const DEFAULT_MULTIPLIER = 100;
export const DEFAULT_RATE = 0.04;

/** At-expiry analysis of a strategy at its first expiry. */
export interface ExpiryAnalysis {
  maxProfit: number | 'unlimited';
  maxLoss: number | 'unlimited';
  /** Underlying prices where P&L crosses zero, ascending. */
  breakevens: number[];
  /** True when computed numerically (multi-expiry strategies). */
  approx: boolean;
}

export interface NetGreeks {
  delta: number;
  gamma: number;
  /** Per calendar day, in currency. */
  theta: number;
  /** Per 1 volatility point, in currency. */
  vega: number;
}

export interface CurvePoint {
  x: number;
  y: number;
}
