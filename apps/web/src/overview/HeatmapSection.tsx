import { useEffect, useMemo, useRef, useState } from 'react';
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
import {
  HEATMAP_TOP,
  PERIOD_COLOR,
  heatLiveCap,
  type OverviewUniverse,
  type SectorPeriod,
} from './model';

/** True once `ref`'s element has been in the viewport (latched: it never goes back). */
function useSeen(ref: React.RefObject<HTMLElement | null>): boolean {
  // No observer (old engines): treat it as seen.
  const [seen, setSeen] = useState(() => typeof IntersectionObserver === 'undefined');
  useEffect(() => {
    const el = ref.current;
    if (!el || seen) return;
    const io = new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting)) {
        setSeen(true);
        io.disconnect();
      }
    });
    io.observe(el);
    return () => io.disconnect();
  }, [ref, seen]);
  return seen;
}

/** Heatmap of the picked universe (top 500 by market cap), grouped by sector. */
export function HeatmapSection({
  universe,
  server,
  asOf,
  period,
}: {
  universe: OverviewUniverse;
  server: boolean;
  asOf: string | null;
  period: SectorPeriod;
}) {
  const t = useT();
  const ref = useRef<HTMLElement>(null);
  const seen = useSeen(ref);
  const scan = useHeatmapScan(universe, seen && server, asOf);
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
      className="ov-card ov-heat"
      aria-labelledby="ov-h-heat"
      data-testid="ov-heatmap"
    >
      <h2 className="ov-label" id="ov-h-heat">
        {t('ov.heatmap', { n: scan.data ? Math.min(HEATMAP_TOP, total) : HEATMAP_TOP })}
      </h2>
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
