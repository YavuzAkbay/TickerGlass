/** Glue between the valuation and the pure rebalancing math (packages/portfolio/src/rebalance.ts). */
import type { CashRow, RebalanceHolding, ValuationRow } from '@tickerglass/portfolio';
import { COUNTRY_CRYPTO, listingCountry, UNCLASSIFIED, type Classify } from './allocation';

/**
 * Held positions in base-currency terms. `price` is one share in the base currency (the quote x
 * the live FX rate, so a foreign listing is converted); crypto trades in fractions.
 */
export function rebalanceHoldings(
  rows: readonly ValuationRow[],
  classify: Classify,
): RebalanceHolding[] {
  return rows
    .filter((r) => r.quantity > 0)
    .map((r) => {
      const c = classify(r.symbol);
      const sector = c?.sector?.trim();
      const price =
        r.last !== null && r.fxRate !== null && r.last > 0 && r.fxRate > 0
          ? r.last * r.fxRate
          : null;
      return {
        symbol: r.symbol,
        group: sector ? sector : UNCLASSIFIED,
        value: r.marketValueBase,
        price,
        quantity: r.quantity,
        fractional: listingCountry(r.symbol, c?.type) === COUNTRY_CRYPTO,
      };
    });
}

/** Cash of every currency in the base currency; a currency without a rate is left out. */
export const cashInBase = (cash: readonly CashRow[]): number =>
  cash.reduce((a, c) => a + (c.valueBase ?? 0), 0);

/** Currencies holding cash that cannot be converted (no exchange rate): not in `cashInBase`. */
export const cashUnconverted = (cash: readonly CashRow[]): string[] =>
  cash.filter((c) => c.valueBase === null && c.amount !== 0).map((c) => c.currency);

export type RebalanceLevel = 'holding' | 'sector';

/**
 * The editor's unsaved state of one portfolio. Rows are text so a half-typed number survives;
 * each level keeps its own rows. Lives in the store (not persisted) so it outlives the section.
 */
export interface RebalanceDraft {
  level: RebalanceLevel;
  rows: Record<RebalanceLevel, Record<string, string>>;
  band: string;
  deposit: string;
  /** A save was refused because the portfolio changed elsewhere: this draft is older than it. */
  stale: boolean;
}

export const weightsToText = (w: Readonly<Record<string, number>>): Record<string, string> =>
  Object.fromEntries(Object.entries(w).map(([k, v]) => [k, String(v)]));

/** The draft that shows exactly the saved targets (none: no rows, band 0, holding level). */
export function draftFromSaved(
  saved: { level: RebalanceLevel; weights: Record<string, number>; bandPct: number } | null,
): RebalanceDraft {
  return {
    level: saved?.level ?? 'holding',
    rows: {
      holding: saved?.level === 'holding' ? weightsToText(saved.weights) : {},
      sector: saved?.level === 'sector' ? weightsToText(saved.weights) : {},
    },
    band: String(saved?.bandPct ?? 0),
    deposit: '',
    stale: false,
  };
}

/**
 * Current weights as targets: percents rounded to one decimal (down, so the sum never exceeds
 * 100) over the pro-forma total. Keys under 0.05% are dropped.
 */
export function seedWeights(
  holdings: readonly RebalanceHolding[],
  level: 'holding' | 'sector',
  cash: number,
): Record<string, number> {
  const by = new Map<string, number>();
  let positions = 0;
  for (const h of holdings) {
    if (h.value === null) continue;
    const k = level === 'holding' ? h.symbol : h.group;
    by.set(k, (by.get(k) ?? 0) + h.value);
    positions += h.value;
  }
  const total = positions + cash;
  const out: Record<string, number> = {};
  if (total <= 0) return out;
  for (const [k, v] of by) {
    const w = Math.floor((v / total) * 1000) / 10;
    if (w > 0) out[k] = w;
  }
  return out;
}

/** The draft's weights as numbers; null for a field that is not a number from 0 to 100. */
export function parseWeights(
  fields: Readonly<Record<string, string>>,
): Record<string, number> | null {
  const out: Record<string, number> = {};
  for (const [k, raw] of Object.entries(fields)) {
    const n = raw.trim() === '' ? NaN : Number(raw);
    if (!Number.isFinite(n) || n < 0 || n > 100) return null;
    out[k] = n;
  }
  return out;
}

export const MAX_TARGETS = 200;
export const MAX_BAND = 50;
