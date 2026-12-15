/**
 * The active portfolio on the chart: a marker per buy and sell of the chart's symbol and a
 * dotted line at the open position's average cost (group `portfolio`). Pure.
 */
import {
  canonicalSymbol,
  PALETTE,
  type ChartMarker,
  type ChartPriceLine,
} from '@tickerglass/engine';
import { computeLedger, type CostMethod } from '@tickerglass/portfolio';
import type { Transaction } from '../api/portfolio';
import { fmtQty } from './fmt';
import { toTxs } from './model';
import { unitFactor } from './subunit';

export const PORTFOLIO_GROUP = 'portfolio';
/** Neutral trade colour: buys and sells are told apart by the arrow, not by jade / coral. */
export const TRADE_COLOR = PALETTE.primary;
const MAX_MARKERS = 500;

export function canon(symbol: string): string {
  try {
    return canonicalSymbol(symbol);
  } catch {
    return symbol.trim().toUpperCase();
  }
}

const compact = (n: number): string => String(Number(n.toPrecision(7)));

export interface Overlay {
  markers: ChartMarker[];
  lines: ChartPriceLine[];
}

/**
 * `chartCurrency` is the chart's quote currency: a position kept in GBP on a GBp chart has its
 * average cost scaled to pence. With `before` (replay clock, unix seconds), later trades are left
 * out and the line reflects the position at that time.
 */
export function buildOverlay(
  transactions: readonly Transaction[],
  symbol: string,
  costMethod: CostMethod,
  chartCurrency: string | null | undefined,
  before: number = Infinity,
): Overlay {
  const sym = canon(symbol);
  const rows = transactions.filter((t) => {
    if (!t.symbol || canon(t.symbol) !== sym) return false;
    return Date.parse(t.time) / 1000 < before;
  });
  if (!rows.length) return { markers: [], lines: [] };

  const markers: ChartMarker[] = [];
  for (let i = rows.length - 1; i >= 0 && markers.length < MAX_MARKERS; i--) {
    const t = rows[i]!;
    if (t.kind !== 'buy' && t.kind !== 'sell') continue;
    const buy = t.kind === 'buy';
    markers.push({
      id: t.id,
      time: Math.floor(Date.parse(t.time) / 1000),
      position: buy ? 'belowBar' : 'aboveBar',
      color: TRADE_COLOR,
      shape: buy ? 'arrowUp' : 'arrowDown',
      tooltip: `${buy ? 'Bought' : 'Sold'} ${fmtQty(t.quantity)} @ ${compact(t.price ?? 0)} ${t.currency}`,
    });
  }

  const ledger = computeLedger(toTxs(rows), { costMethod });
  const lines: ChartPriceLine[] = [];
  for (const p of ledger.positions) {
    if (p.quantity <= 1e-9 || !Number.isFinite(p.avgCost)) continue;
    // Ledger units -> chart units (e.g. GBP -> GBp); skip a currency the chart is not quoted in.
    const f = unitFactor(chartCurrency, p.currency);
    const sameCcy = !chartCurrency || chartCurrency === p.currency || f !== 1;
    if (!sameCcy) continue;
    lines.push({
      id: `avg-${p.currency}`,
      paneId: 'main',
      price: p.avgCost / f,
      color: TRADE_COLOR,
      lineStyle: 'dotted',
      label: `Avg cost ${compact(p.avgCost)} · ${fmtQty(p.quantity)} sh`,
      axisLabel: false,
    });
  }
  return { markers, lines };
}
