/**
 * After an import or delete: forget what this tab cached about the symbol and reload the
 * charts that read it.
 */
import { tryParseSymbolExpression } from '@tickerglass/engine';
import { externalSymbols, getIndicator } from '@tickerglass/indicators';
import { clearJsonCache } from '../api/client';
import type { ChartSession } from '../chart/session';
import { forgetSparklines } from '../quotes/sparklines';
import { getQuoteStream } from '../quotes/stream';
import { useChartStore } from '../store/chart';
import { forgetSymbolMeta } from '../watchlist/page/symbolMeta';
import { bumpLocalDataEpoch } from './epoch';

/** `text` (a symbol or an expression) reads `symbol`. */
function reads(text: string, symbol: string): boolean {
  const parsed = tryParseSymbolExpression(text);
  return parsed.ok && parsed.value.symbols.includes(symbol);
}

/** The chart's symbol, an overlay or an indicator input reads `symbol`. */
export function chartReads(session: ChartSession, symbol: string): boolean {
  if (reads(session.chart.getSymbol(), symbol)) return true;
  if (session.compares.getState().items.some((c) => reads(c.symbol, symbol))) return true;
  return session.indicators.getState().instances.some((inst) => {
    const def = getIndicator(inst.type);
    return !!def && externalSymbols(def, inst.inputs).some((s) => reads(s, symbol));
  });
}

export async function refreshLocalSymbol(symbol: string): Promise<void> {
  // Lazy: the feed module reads `location` at import, which non-browser importers lack.
  const { feed } = await import('../chart/feed');
  feed.forgetSymbol?.(symbol);
  clearJsonCache();
  forgetSparklines(symbol);
  forgetSymbolMeta(symbol);
  getQuoteStream().forget(symbol);
  bumpLocalDataEpoch();
  for (const session of useChartStore.getState().sessions.values())
    if (chartReads(session, symbol)) void session.chart.reload();
}
