import type { ValuationRow } from '@tickerglass/portfolio';

export interface Mover {
  symbol: string;
  /** Today's change in the base currency. */
  value: number;
}

/** Money each holding made or lost today, best first; holdings without a price or rate are left out. */
export function movers(rows: readonly ValuationRow[]): Mover[] {
  const by = new Map<string, number>();
  for (const r of rows)
    if (r.dayChangeBase !== null) by.set(r.symbol, (by.get(r.symbol) ?? 0) + r.dayChangeBase);
  return [...by]
    .map(([symbol, value]) => ({ symbol, value }))
    .sort((a, b) => b.value - a.value || a.symbol.localeCompare(b.symbol));
}
