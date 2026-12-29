import { useMemo, useRef, useState } from 'react';
import { HeatmapPanel } from '../heatmap/HeatmapPanel';
import { type ColorMetricId, type HeatSymbol } from '../heatmap/metrics';
import { liveHeatmapSymbols } from '../heatmap/ScreenerHeatmap';
import { useT } from '../i18n';
import { useLiveQuotes } from '../quotes/hooks';
import { openInChart, openRowMenu } from '../screener/page/actions';
import type { ScanRow } from '../screener/server/types';
import type { UniverseSymbol } from '../screener/universe/types';
import { useChartView } from '../store/chartView';
import { useHeatmapScan } from './hooks';
import { useSeen } from './useSeen';
import {
  HEATMAP_TOP,
  PERIOD_COLOR,
  heatLiveCap,
  type OverviewUniverse,
  type Sector,
  type SectorPeriod,
} from './model';

/** Heatmap of the picked universe (top 500 by market cap), grouped by sector. */
export function HeatmapSection({
  universe,
  server,
  asOf,
  period,
  sector,
}: {
  universe: OverviewUniverse;
  server: boolean;
  asOf: string | null;
  period: SectorPeriod;
  sector: Sector | null;
}) {
  const t = useT();
  const ref = useRef<HTMLElement>(null);
  const seen = useSeen(ref);
  const scan = useHeatmapScan(universe, seen && server, asOf, sector);
  const chartSymbol = useChartView((s) => s.symbol);
  const [focus, setFocus] = useState<string | null>(null);
  // The colour metric is local to this screen: it follows the sector period (also on first open)
  // and the panel's picker overrides it until the period changes again.
  const [colorBy, setColorBy] = useState<ColorMetricId>(PERIOD_COLOR[period]);
  const [seenPeriod, setSeenPeriod] = useState(period);
  if (seenPeriod !== period) {
    setSeenPeriod(period);
    setColorBy(PERIOD_COLOR[period]);
  }

  const rows = useMemo(() => scan.data?.rows ?? [], [scan.data]);
  const snap = useMemo(() => Object.fromEntries(rows.map((r) => [r.symbol, r])), [rows]);
  const symbols = useMemo<HeatSymbol[]>(
    () =>
      rows.map((r) => ({
        symbol: r.symbol,
        name: r.name,
        group: typeof r.values.sector === 'string' && r.values.sector ? r.values.sector : r.group,
        cap: null,
        snap: r.values,
      })),
    [rows],
  );
  const live = useMemo(() => {
    const syms: UniverseSymbol[] = rows.map((r, i) => ({
      symbol: r.symbol,
      name: r.name,
      rank: i + 1,
      group: r.group,
    }));
    return liveHeatmapSymbols(syms, snap as Record<string, Pick<ScanRow, 'values'>>, heatLiveCap());
  }, [rows, snap]);
  const quotes = useLiveQuotes(live);
  const total = scan.data?.total ?? 0;
  const notes = [
    total > rows.length ? t('hm.truncated', { shown: rows.length, total }) : null,
    live.length < rows.length ? t('hm.liveCap', { n: live.length }) : null,
  ].filter((n): n is string => n !== null);

  return (
    <section
      ref={ref}
      className="sx-block ov-heat"
      aria-labelledby="ov-h-heat"
      data-testid="ov-heatmap"
    >
      <div className="sx-head">
        <h3 id="ov-h-heat">{sector ? t(sector.name) : t('mkt.allSectors')}</h3>
        {rows.length > 0 ? (
          <span className="sx-hint">{t('mkt.topByCap', { n: Math.min(HEATMAP_TOP, total) })}</span>
        ) : null}
      </div>
      <div className="ov-heat-box">
        <HeatmapPanel
          symbols={symbols}
          quotes={quotes}
          grouped
          focus={focus}
          onFocus={setFocus}
          onOpen={openInChart}
          onMenu={(symbol, x, y) => openRowMenu(symbol, x, y, t)}
          current={chartSymbol}
          loading={server && (!seen || scan.loading)}
          error={scan.error}
          onRetry={scan.retry}
          emptyTitle={t(server ? 'scr.noMatchTitle' : 'ov.snapshot.missingTitle')}
          emptyText={t(server ? 'scr.noMatchText' : 'ov.snapshot.missing')}
          note={notes.length ? notes.join(' · ') : null}
          ariaLabel={t('hm.screenerLabel')}
          colorBy={colorBy}
          onColorBy={setColorBy}
        />
      </div>
    </section>
  );
}
