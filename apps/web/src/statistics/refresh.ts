/** After the countries changed or the downloads were cleared: reload what shows a statistic. */
import { clearJsonCache, errorMessage } from '../api/client';
import { toast } from '../ui/Toast';
import { getStatistics, putAreas } from './api';
import { getActiveSession, useChartStore } from '../store/chart';
import { forgetSparklines } from '../quotes/sparklines';
import { getQuoteStream } from '../quotes/stream';
import { forgetSymbolMeta } from '../watchlist/page/symbolMeta';
import { chartSymbols } from './sources';
import { areaOf, statsSymbolsIn } from './symbol';

/** Turn on the countries of `symbols`, keeping the others, and load the charts waiting for them. */
export async function turnOnAreas(symbols: readonly string[]): Promise<void> {
  try {
    const { areas } = await getStatistics();
    const wanted = new Set(symbols.map(areaOf));
    await putAreas(areas.filter((a) => a.enabled || wanted.has(a.code)).map((a) => a.code));
    await refreshStatistics();
  } catch (err) {
    // Only administrators can change the countries: the server says so.
    toast(errorMessage(err), 'error');
  }
}

export async function refreshStatistics(): Promise<void> {
  if (!getActiveSession()) return;
  // Lazy: the feed module reads `location` at import, which non-browser importers lack.
  const { feed } = await import('../chart/feed');
  clearJsonCache();
  for (const session of useChartStore.getState().sessions.values()) {
    const symbols = statsSymbolsIn(chartSymbols(session.chart));
    if (!symbols.length) continue;
    for (const symbol of symbols) {
      feed.forgetSymbol?.(symbol);
      forgetSparklines(symbol);
      forgetSymbolMeta(symbol);
      getQuoteStream().forget(symbol);
    }
    session.info.setState({ error: null });
    void session.chart.reload();
  }
}
