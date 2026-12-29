import { ArrowLeft, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useT } from '../i18n';
import { ScreenSizeButton } from '../navigator/SizeButton';
import { useScreenerStatus } from '../screener/server/hooks';
import { screenerMode } from '../screener/server/mode';
import { useUiStore } from '../store/ui';
import { IconButton } from '../ui/IconButton';
import { Segmented } from '../ui/Segmented';
import '../ui/section.css';
import { BreadthSection } from './BreadthSection';
import { HeatmapSection } from './HeatmapSection';
import { IndexTiles } from './IndexTiles';
import { MoversSection } from './MoversSection';
import { OVERVIEW_UNIVERSE_IDS, OVERVIEW_UNIVERSES, SECTORS } from './model';
import { useOverviewPrefs } from './prefs';
import { RotationSection } from './RotationSection';
import { PeriodToggle, SectorsSection } from './SectorsSection';
import './overview.css';

/**
 * The Market screen (ui store `screen === 'overview'`): index strip, heatmap with movers, breadth
 * and rotation below it, and the sector list that narrows them. docs/overview.md.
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
  const [picked, setPicked] = useState<string | null>(null);
  const sector = SECTORS.find((s) => s.symbol === picked) ?? null;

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
    <div className="ov-root" role="region" aria-label={t('mkt.title')} data-testid="ov-root">
      <header className="ov-header">
        <IconButton
          icon={ArrowLeft}
          label={t('scr.back')}
          tipSide="bottom"
          className="ov-back"
          data-testid="ov-back"
          onClick={() => useUiStore.getState().closeScreen()}
        />
        <h1 className="ov-title">{t('mkt.title')}</h1>
        {sector ? (
          <button
            type="button"
            className="sx-chip ov-chip"
            aria-pressed="true"
            aria-label={t('mkt.removeSector', { sector: t(sector.name) })}
            data-testid="ov-sector-chip"
            onClick={() => setPicked(null)}
          >
            {t(sector.name)}
            <X size={12} aria-hidden="true" />
          </button>
        ) : null}
        <span className="ov-spacer" />
        <div className="ov-scope">
          {server && asOf ? (
            <span className="sx-hint ov-asof" data-testid="ov-asof" title={t('hl.liveNote')}>
              {t('hl.asOf', { date: asOf })}
            </span>
          ) : null}
          <Segmented
            options={OVERVIEW_UNIVERSE_IDS.map((id) => ({
              value: id,
              label: t(OVERVIEW_UNIVERSES[id].label),
            }))}
            value={universeId}
            onChange={(id) => useOverviewPrefs.getState().setUniverse(id)}
            label={t('ov.universe')}
            testId="ov-universe"
          />
        </div>
        <PeriodToggle value={period} onChange={setPeriod} />
        <ScreenSizeButton />
      </header>
      <div className="ov-scroll">
        <IndexTiles />
        <div className="sx-cols ov-cols">
          <div className="ov-main">
            <HeatmapSection
              universe={universe}
              server={server}
              asOf={asOf}
              period={period}
              sector={sector}
            />
            <div className="ov-three">
              <MoversSection
                universe={universe}
                server={server}
                asOf={asOf}
                sector={sector}
                period={period}
              />
              <BreadthSection universe={universe} sector={sector ? t(sector.name) : null} />
              <RotationSection highlight={picked} />
            </div>
          </div>
          <aside className="sx-side">
            <SectorsSection period={period} server={server} picked={picked} onPick={setPicked} />
          </aside>
        </div>
      </div>
    </div>
  );
}
