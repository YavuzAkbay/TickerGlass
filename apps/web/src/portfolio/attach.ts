/** Keep a chart's portfolio overlay (trade markers, average-cost line) in sync with the store. */
import type { ChartSession } from '../chart/session';
import { useReplayStore } from '../replay/store';
import { useUiStore } from '../store/ui';
import { buildOverlay, PORTFOLIO_GROUP } from './overlay';
import { activePortfolio, loadPortfolios, openEditor, usePortfolio } from './store';

/** The overlay needs the active portfolio's rows even when the panel was never opened. */
function ensureLoaded(): void {
  const s = usePortfolio.getState();
  if (s.chartOverlay && s.listStatus === 'idle') void loadPortfolios();
}

export function attachPortfolio(
  session: Pick<ChartSession, 'id' | 'chart' | 'view' | 'info'>,
): () => void {
  const { chart } = session;
  const apply = () => {
    const s = usePortfolio.getState();
    const portfolio = activePortfolio(s);
    if (!s.chartOverlay || !portfolio) {
      chart.setMarkers(PORTFOLIO_GROUP, []);
      chart.setPriceLines(PORTFOLIO_GROUP, []);
      return;
    }
    const replay = useReplayStore.getState();
    const replaying =
      replay.status !== 'off' && Number.isFinite(replay.next) && replay.chartId === session.id;
    const { markers, lines } = buildOverlay(
      s.transactions,
      session.view.getState().symbol,
      portfolio.costMethod,
      session.info.getState().symbolInfo?.currency,
      replaying ? replay.next : Infinity,
    );
    chart.setMarkers(PORTFOLIO_GROUP, markers);
    chart.setPriceLines(PORTFOLIO_GROUP, lines);
  };

  ensureLoaded();
  apply();
  const offs = [
    usePortfolio.subscribe((s, p) => {
      if (s.chartOverlay !== p.chartOverlay) ensureLoaded();
      if (
        s.transactions !== p.transactions ||
        s.activeId !== p.activeId ||
        s.portfolios !== p.portfolios ||
        s.chartOverlay !== p.chartOverlay
      )
        apply();
    }),
    session.view.subscribe((s, p) => {
      if (s.symbol !== p.symbol) apply();
    }),
    session.info.subscribe((s, p) => {
      if (s.symbolInfo?.currency !== p.symbolInfo?.currency) apply();
    }),
    useReplayStore.subscribe((s, p) => {
      if (s.status !== p.status || s.next !== p.next || s.chartId !== p.chartId) apply();
    }),
    chart.on('markerClick', ({ group, id }) => {
      if (group !== PORTFOLIO_GROUP) return;
      const row = usePortfolio.getState().transactions.find((t) => t.id === id);
      if (!row) return;
      useUiStore.getState().showNav('portfolio');
      openEditor(row);
    }),
  ];
  return () => {
    offs.forEach((off) => off());
    chart.setMarkers(PORTFOLIO_GROUP, []);
    chart.setPriceLines(PORTFOLIO_GROUP, []);
  };
}
