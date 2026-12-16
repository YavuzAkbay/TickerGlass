import { ArrowLeft } from 'lucide-react';
import { useEffect } from 'react';
import { useT } from '../i18n';
import { useScreenerStatus } from '../screener/server/hooks';
import { screenerMode } from '../screener/server/mode';
import { useUiStore } from '../store/ui';
import { IconButton } from '../ui/IconButton';
import '../sidebar/watchlist/watchlist.css';
import { BreadthSection } from './BreadthSection';
import { HeatmapSection } from './HeatmapSection';
import { IndexTiles } from './IndexTiles';
import { MoversSection } from './MoversSection';
import { OVERVIEW_UNIVERSE_IDS, OVERVIEW_UNIVERSES } from './model';
import { useOverviewPrefs } from './prefs';
import { RotationSection } from './RotationSection';
import { SectorsSection } from './SectorsSection';
import './overview.css';

/**
 * Full-window market overview (ui store `screen === 'overview'`): index tiles, breadth gauges,
 * sector performance, top movers and a heatmap of one universe. docs/overview.md.
 */
export function OverviewPage() {
  const t = useT();
  const universeId = useOverviewPrefs((s) => s.universe);
  const period = useOverviewPrefs((s) => s.period);
  const setPeriod = useOverviewPrefs((s) => s.setPeriod);
  const universe = OVERVIEW_UNIVERSES[universeId];
  const { status } = useScreenerStatus();
  const server = screenerMode(status) === 'server';
  const asOf = status?.asOf ?? null;

  // Escape goes back to the charts (unless a dialog, popover or menu owns the key).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      if (useUiStore.getState().dialog) return;
      const target = e.target as Element | null;
      if (target?.closest?.('[data-own-escape], .io-popover, [data-modal-open]')) return;
      useUiStore.getState().closeScreen();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  return (
    <div className="ov-root" role="region" aria-label={t('ov.title')} data-testid="ov-root">
      <header className="ov-header">
        <IconButton
          icon={ArrowLeft}
          label={t('scr.back')}
          tipSide="bottom"
          className="ov-back"
          data-testid="ov-back"
          onClick={() => useUiStore.getState().closeScreen()}
        />
        <h1 className="ov-title">{t('ov.title')}</h1>
        {server && asOf ? (
          <span className="ov-asof ov-num" data-testid="ov-asof" title={t('hl.liveNote')}>
            {t('hl.asOf', { date: asOf })}
          </span>
        ) : null}
        <span className="ov-spacer" />
        <div className="wl-seg ov-seg ov-universe" role="group" aria-label={t('ov.universe')}>
          {OVERVIEW_UNIVERSE_IDS.map((id) => (
            <button
              key={id}
              type="button"
              aria-pressed={universeId === id}
              data-testid={`ov-universe-${id}`}
              onClick={() => useOverviewPrefs.getState().setUniverse(id)}
            >
              {t(OVERVIEW_UNIVERSES[id].label)}
            </button>
          ))}
        </div>
      </header>
      <div className="ov-scroll">
        <div className="ov-body">
          <IndexTiles />
          <BreadthSection universe={universe} />
          <SectorsSection period={period} onPeriod={setPeriod} server={server} />
          <RotationSection />
          <MoversSection universe={universe} server={server} asOf={asOf} />
          <HeatmapSection universe={universe} server={server} asOf={asOf} period={period} />
        </div>
      </div>
    </div>
  );
}
