import { Flame } from 'lucide-react';
import { useMemo } from 'react';
import { HotlistRows } from '../hotlists/HotlistRows';
import { useHotlist } from '../hotlists/hooks';
import { KIND_META, liveSymbols, type HotlistKind } from '../hotlists/kinds';
import { useHotlistPrefs } from '../hotlists/prefs';
import { useT } from '../i18n';
import { useLiveQuotes } from '../quotes/hooks';
import { openInChart } from '../screener/page/actions';
import { useChartView } from '../store/chartView';
import { useUiStore } from '../store/ui';
import { ErrorBox } from '../ui/ErrorBox';
import { PanelEmpty } from '../ui/PanelEmpty';
import { Skeleton } from '../ui/Skeleton';
import '../hotlists/hotlists.css';
import { MOVER_KINDS, MOVER_ROWS, type OverviewUniverse } from './model';

function MoverList({
  kind,
  universe,
  asOf,
}: {
  kind: HotlistKind;
  universe: OverviewUniverse;
  asOf: string | null;
}) {
  const t = useT();
  const chartSymbol = useChartView((s) => s.symbol);
  const { data, error, loading, retry } = useHotlist(kind, universe.hotlist, asOf);
  const rows = useMemo(() => (data?.rows ?? []).slice(0, MOVER_ROWS), [data]);
  const quotes = useLiveQuotes(liveSymbols(rows, MOVER_ROWS));
  const label = t(KIND_META[kind].label);

  const more = () => {
    useHotlistPrefs.getState().setKind(kind);
    useHotlistPrefs.getState().setUniverse(universe.hotlist);
    useUiStore.getState().closeScreen();
    useUiStore.getState().showNav('hotlists');
  };

  let body;
  if (error && !data) body = <ErrorBox message={error} retry={retry} />;
  else if (!data || loading) body = <Skeleton />;
  else if (rows.length === 0)
    body = (
      <p className="ov-mover-none io-enter" data-testid={`ov-movers-none-${kind}`}>
        {t('hl.none.title', { kind: label })}
      </p>
    );
  else
    body = (
      <div className="io-enter">
        <div className="hl-head ov-hl-head" aria-hidden="true">
          <span>{t('hl.col.symbol')}</span>
          <span className="hl-num">{t('hl.col.last')}</span>
          <span className="hl-num">{t('hl.col.chg')}</span>
          <span className="hl-num hl-metric">{t(KIND_META[kind].metric)}</span>
        </div>
        <HotlistRows
          rows={rows}
          kind={kind}
          quotes={quotes}
          chartSymbol={chartSymbol}
          label={label}
          onOpen={openInChart}
        />
      </div>
    );

  return (
    <div className="ov-mover" data-testid={`ov-mover-${kind}`}>
      <div className="ov-mover-head">
        <h3 className="ov-sublabel">{label}</h3>
        <button type="button" className="ov-more" data-testid={`ov-more-${kind}`} onClick={more}>
          {t('ov.movers.more')}
        </button>
      </div>
      {body}
    </div>
  );
}

/** Top movers and gaps of the picked universe: four compact hotlists with live prices. */
export function MoversSection({
  universe,
  server,
  asOf,
}: {
  universe: OverviewUniverse;
  server: boolean;
  asOf: string | null;
}) {
  const t = useT();
  return (
    <section className="ov-card" aria-labelledby="ov-h-movers" data-testid="ov-movers">
      <h2 className="ov-label" id="ov-h-movers">
        {t('ov.movers')}
      </h2>
      {server ? (
        <div className="ov-movers-grid">
          {MOVER_KINDS.map((k) => (
            <MoverList key={k} kind={k} universe={universe} asOf={asOf} />
          ))}
        </div>
      ) : (
        <PanelEmpty
          icon={Flame}
          title={t('hl.empty.title')}
          text={t('ov.snapshot.missing')}
          testId="ov-movers-empty"
        />
      )}
    </section>
  );
}
