/** Pure helpers of the insider-trades section (filtering, labels, summary). */
import type { InsiderSummary, InsiderTrade } from '../api/insiders';

/** The open-market trades the summary and the default filter count: codes P / S, not derivative. */
export const isOpenMarket = (t: InsiderTrade): boolean =>
  !t.derivative && (t.code === 'P' || t.code === 'S');

/** `trades` (newest first) narrowed to open-market ones when `openOnly`. */
export function filterTrades(trades: InsiderTrade[], openOnly: boolean): InsiderTrade[] {
  return openOnly ? trades.filter(isOpenMarket) : trades;
}

const CODE_LABELS: Record<string, string> = {
  P: 'Buy',
  S: 'Sell',
  A: 'Award',
  M: 'Exercise',
  F: 'Tax',
  G: 'Gift',
  D: 'Disposed',
  C: 'Conversion',
  X: 'Exercise',
};

/** Short type label of a transaction: "Buy", "Sell", ... or the raw code when unknown. */
export function codeLabel(t: Pick<InsiderTrade, 'code' | 'derivative'>): string {
  const base = CODE_LABELS[t.code] ?? t.code;
  return t.derivative && (t.code === 'P' || t.code === 'S') ? `${base} (deriv.)` : base;
}

/** Value of a trade: the reported one, else shares x price, else null. */
export function tradeValue(t: Pick<InsiderTrade, 'value' | 'shares' | 'price'>): number | null {
  if (typeof t.value === 'number' && Number.isFinite(t.value)) return t.value;
  if (typeof t.shares === 'number' && typeof t.price === 'number') return t.shares * t.price;
  return null;
}

/** Direction of the summary's net value: 'up' (net buying), 'down' (net selling) or ''. */
export function netDirection(s: Pick<InsiderSummary, 'net_value'>): 'up' | 'down' | '' {
  if (s.net_value > 0) return 'up';
  if (s.net_value < 0) return 'down';
  return '';
}

/** Whether the summary has any open-market activity to talk about. */
export const hasActivity = (s: InsiderSummary): boolean => s.buys + s.sells > 0;
