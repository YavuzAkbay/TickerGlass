import { Flame, ScanSearch } from 'lucide-react';
import { useMemo } from 'react';
import { commands } from '../commands/registry';
import { HotlistRows } from '../hotlists/HotlistRows';
import { useHotlist, useListInfos } from '../hotlists/hooks';
import {
  HOTLIST_KINDS,
  KIND_META,
  liveSymbols,
  resolveUniverse,
  universeOptions,
  type HotlistKind,
  type HotlistRow,
} from '../hotlists/kinds';
import { isMoversKind, useHotlistPrefs } from '../hotlists/prefs';
import { useT } from '../i18n';
import { useLiveQuotes } from '../quotes/hooks';
import { openInChart } from '../screener/page/actions';
import { scan } from '../screener/server/api';
import { useScreenerStatus } from '../screener/server/hooks';
import { useChartView } from '../store/chartView';
import { ErrorBox } from '../ui/ErrorBox';
import { PanelEmpty } from '../ui/PanelEmpty';
import { Skeleton } from '../ui/Skeleton';
import '../hotlists/hotlists.css';
import { useLoad } from './hooks';
import { LEADER_ROWS, type OverviewUniverse, type Sector, type SectorPeriod } from './model';
import { hasSectors, moversScan, scanToRows } from './movers';

/** One ranking: from the hotlist API, or a screener scan where that cannot answer. */
function useRanking(
  kind: HotlistKind,
  enabled: boolean,
  universe: string | null,
  sector: Sector | null,
  period: SectorPeriod | null,
  asOf: string | null,
) {
  const request = enabled && universe ? moversScan(kind, universe, sector, period) : null;
  const list = useHotlist(kind, enabled && !request ? universe : null, asOf);
  const scanned = useLoad(
    request ? `movers:${JSON.stringify(request)}:${asOf ?? ''}` : null,
    async (signal) => {
      const res = await scan(request!, { signal });
      return scanToRows(res.rows, request!.sort.field);
    },
  );
  if (request)
    return {
      rows: scanned.data,
      error: scanned.error,
      loading: scanned.loading,
      retry: scanned.retry,
    };
  return {
    rows: list.data?.rows ?? null,
    error: list.error,
    loading: list.loading,
    retry: list.retry,
  };
}

const NO_ROWS: HotlistRow[] = [];

/** Gainers and losers, or any hotlist, narrowed to the picked sector; prices are live. */
export function MoversSection({
  universe,
  server,
  asOf,
  sector,
  period,
}: {
  universe: OverviewUniverse;
  server: boolean;
  asOf: string | null;
  sector: Sector | null;
  period: SectorPeriod;
}) {
  const t = useT();
  const { status, loaded } = useScreenerStatus();
  const { lists, ready } = useListInfos();
  const kind = useHotlistPrefs((s) => s.kind);
  const saved = useHotlistPrefs((s) => s.universe);
  const chartSymbol = useChartView((s) => s.symbol);
  const options = useMemo(() => universeOptions(lists), [lists]);
  const override = ready && saved !== null && options.some((o) => o.id === saved) ? saved : null;
  // A saved choice can only be checked once the lists are in: wait, do not rank twice.
  const uni = saved !== null && !ready ? null : resolveUniverse(saved, options, universe.hotlist);
  const leaders = kind === 'leaders';
  const narrowed = sector && uni && hasSectors(uni) ? sector : null;
  const rankPeriod = leaders ? period : null;
  const first = useRanking(leaders ? 'gainers' : kind, server, uni, narrowed, rankPeriod, asOf);
  const second = useRanking('losers', server && leaders, uni, narrowed, rankPeriod, asOf);

  const rows = useMemo(() => {
    if (!first.rows || (leaders && !second.rows)) return null;
    if (!leaders) return first.rows;
    // Losers read upward to the worst one at the bottom.
    return [
      ...first.rows.slice(0, LEADER_ROWS),
      ...(second.rows ?? NO_ROWS).slice(0, LEADER_ROWS).reverse(),
    ];
  }, [first.rows, second.rows, leaders]);
  const quotes = useLiveQuotes(liveSymbols(rows ?? NO_ROWS));
  const error = first.error ?? (leaders ? second.error : null);
  const loading = first.loading || (leaders && second.loading);
  // The bars show the change the ranking used: a live one could paint a "gainer" red.
  const max = leaders ? Math.max(0, ...(rows ?? NO_ROWS).map((r) => Math.abs(r.value ?? 0))) : 0;
  const label = t(leaders ? 'mkt.kind.leaders' : KIND_META[kind].label);

  const openScreener = {
    label: t('hl.openScreener'),
    icon: ScanSearch,
    testId: 'hl-open-screener',
    onClick: () => commands.execute('view.screener'),
  };

  let body;
  if (!loaded) body = <Skeleton />;
  else if (!server) {
    const building = status?.reason === 'first_run' && !!status.running;
    body = (
      <PanelEmpty
        icon={Flame}
        title={t('hl.empty.title')}
        text={t(
          building ? 'hl.empty.building' : status ? 'hl.empty.noSnapshot' : 'hl.empty.offline',
        )}
        action={openScreener}
        testId="ov-movers-empty"
      />
    );
  } else if (error && !rows)
    body = (
      <ErrorBox
        message={error}
        retry={() => {
          first.retry();
          second.retry();
        }}
      />
    );
  else if (!rows) body = <Skeleton />;
  else if (rows.length === 0)
    body = (
      <PanelEmpty
        icon={Flame}
        title={leaders ? t('mkt.movers.none') : t('hl.none.title', { kind: label })}
        text={t('hl.none.text')}
        action={openScreener}
        testId="hl-none"
      />
    );
  else
    body = (
      <>
        {leaders ? null : (
          <div className="hl-head" aria-hidden="true">
            <span>{t('hl.col.symbol')}</span>
            <span className="hl-num">{t('hl.col.last')}</span>
            <span className="hl-num">{t('hl.col.chg')}</span>
            <span className="hl-num hl-metric">{t(KIND_META[kind].metric)}</span>
          </div>
        )}
        <HotlistRows
          rows={rows}
          kind={leaders ? 'gainers' : kind}
          quotes={quotes}
          chartSymbol={chartSymbol}
          label={label}
          onOpen={openInChart}
          {...(leaders ? { barMax: max } : {})}
        />
      </>
    );

  return (
    <section className="sx-block ov-movers" aria-labelledby="ov-h-movers" data-testid="ov-movers">
      <div className="sx-head">
        <h3 id="ov-h-movers">{t('mkt.movers')}</h3>
        <span className="sx-spacer" />
        {server && rows && rows.length > 0 ? (
          <button
            type="button"
            className="ov-link"
            data-testid="hl-open-screener"
            onClick={openScreener.onClick}
          >
            {openScreener.label}
          </button>
        ) : null}
      </div>
      <div className="ov-pickers">
        <select
          className="io-input ov-select"
          aria-label={t('hl.kind')}
          data-testid="hl-kind"
          value={kind}
          onChange={(e) => {
            if (isMoversKind(e.target.value)) useHotlistPrefs.getState().setKind(e.target.value);
          }}
        >
          <option value="leaders">{t('mkt.kind.leaders')}</option>
          {HOTLIST_KINDS.map((k) => (
            <option key={k} value={k}>
              {t(KIND_META[k].label)}
            </option>
          ))}
        </select>
        <select
          className="io-input ov-select"
          aria-label={t('hl.universe')}
          data-testid="hl-universe"
          value={override ?? ''}
          disabled={!ready}
          onChange={(e) => useHotlistPrefs.getState().setUniverse(e.target.value || null)}
        >
          <option value="">{t('mkt.uni.page')}</option>
          {options.map((o) => (
            <option key={o.id} value={o.id}>
              {o.key ? t(o.key) : o.name}
            </option>
          ))}
        </select>
      </div>
      {sector && uni && !hasSectors(uni) ? (
        <p className="sx-hint ov-note">{t('mkt.movers.stocksOnly')}</p>
      ) : null}
      <div className="ov-movers-body" aria-busy={loading}>
        {body}
      </div>
      {server && asOf ? (
        <p className="sx-hint ov-note" data-testid="hl-asof">
          {t(leaders ? 'mkt.movers.leadersAsOf' : 'mkt.movers.asOf', { date: asOf })}
        </p>
      ) : null}
    </section>
  );
}
