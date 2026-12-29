import { ChartLine, ListPlus } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { commands } from '../../commands/registry';
import { ScreenerHeatmap } from '../../heatmap/ScreenerHeatmap';
import { HEATMAP_LIVE_CAP } from '../../heatmap/metrics';
import { useT } from '../../i18n';
import { useLiveQuotes } from '../../quotes/hooks';
import { useQuoteStore } from '../../quotes/store';
import { downloadBlob } from '../../persist/layouts';
import { useUiStore } from '../../store/ui';
import { useContextMenuOpen } from '../../ui/ContextMenu';
import { useIsMobile } from '../../ui/useMediaQuery';
import type { MenuItem } from '../../ui/Menu';
import { useStableOrder } from '../../ui/useStableOrder';
import { toast } from '../../ui/Toast';
import { sortedLists } from '../../watchlist/model';
import { useWatchlistStore } from '../../watchlist/store';
import {
  applyLiveFilters,
  CLASS_LABEL,
  countFilters,
  effectiveUniverseSize,
  EMPTY_FILTERS,
  hasQuoteFilters,
  invalidRanges,
  liveCapBillions,
  PAGE_SIZES,
  UNIVERSE_SIZES,
  sanitizeFilters,
  scanPlan,
  sortResults,
  type RangeFilter,
  type ScreenerFilters,
} from '../model';
import { formatShort } from '../rules/rules';
import { presetOf, PRESETS } from '../presets';
import { SCREENER_ALL_COLUMNS, useScreenerPrefs, type ScreenerColumnId } from '../screenerPrefs';
import { screenerCsv, screenerCsvFilename } from '../screenerCsv';
import { getUniverse } from '../universe';
import { SCREENER_CLASSES, type ScreenerClass, type Universe } from '../universe/types';
import { screenerMode } from '../server/mode';
import { useScreenerStatus } from '../server/hooks';
import type { StatusResponse } from '../server/types';
import { addAllToList, openInChart, openRowMenu } from './actions';
import { UniversePicker } from './UniversePicker';
import { withConditionColumns } from './conditionColumns';
import { ScreenerPlot, type PlotPoint } from '../plot/ScreenerPlot';
import { ClientRecipe } from '../recipe/ClientRecipe';
import { formatValue } from '../recipe/conditions';
import { activeLive } from '../recipe/liveConditions';
import { PRESET_KEYS } from '../recipe/LiveFilters';
import { scrColumns } from './pageColumns';
import { ResultsTable, type HoldKind } from './ResultsTable';
import { ScanStrip } from './ScanStrip';
import { ScreenerDetail } from './ScreenerDetail';
import { ScreenerHeader } from './ScreenerHeader';
import { ServerScreener } from './ServerScreener';
import { useSnapshotStatus } from './snapshotStatus';
import { useStickyRows } from './useStickyRows';
import './page.css';

/** The live order commits at most this often (ms). */
const ORDER_INTERVAL_MS = 1500;

const symbolOf = (s: { symbol: string }): string => s.symbol;

/**
 * Full-window market screener (ui store `screen === 'screener'`). Two engines
 * behind one page: with a finished server snapshot (`status.supported && asOf`) the
 * rules, sorting and paging run on the server (`ServerScreener`); otherwise the
 * live-only client screener below runs, with the snapshot banner explaining why.
 */
export function ScreenerPage() {
  const t = useT();
  const { status, loaded, refresh } = useScreenerStatus();
  // The two engines handle Escape themselves; until one is up, it closes the screen.
  useEffect(() => {
    if (loaded) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      if (useUiStore.getState().dialog) return;
      const target = e.target as Element | null;
      if (target?.closest?.('[data-own-escape], .io-popover, [data-modal-open]')) return;
      useUiStore.getState().closeScreen();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [loaded]);
  if (!loaded)
    return (
      <div className="scr-root" role="region" aria-label={t('scr.title')} data-testid="scr-root">
        <ScreenerHeader
          onBack={() => useUiStore.getState().closeScreen()}
          onExportCsv={() => undefined}
          detailOpen={false}
          onToggleDetail={() => undefined}
        />
        <div className="scr-loading" aria-live="polite">
          <ChartLine size={34} strokeWidth={1.1} aria-hidden="true" />
          <div className="scr-empty-title">{t('scr.loading')}</div>
        </div>
      </div>
    );
  return screenerMode(status) === 'server' && status ? (
    <ServerScreener status={status} onRefresh={refresh} />
  ) : (
    <ClientScreener status={status} onRefresh={refresh} />
  );
}

/**
 * The live-only screener. Scans a static universe with live quotes; filtering,
 * sorting and paging are all client-side. Static filters (search, group, exchange, cap) cut the
 * whole class universe first, then only the top N of what is left is
 * subscribed for quotes, so quote demand is bounded by the universe option and
 * never by the result count. Price / change / volume bounds can only judge
 * those subscribed symbols.
 */
function ClientScreener({
  status,
  onRefresh,
}: {
  status: StatusResponse | null;
  onRefresh: () => void;
}) {
  const t = useT();
  const prefs = useScreenerPrefs();
  const {
    tab,
    filters,
    sort,
    pageSize,
    universeSize,
    columns,
    density,
    detailOpen,
    view,
    groupBy,
  } = prefs;
  const heat = view === 'heatmap';
  const plot = view === 'plot';
  const sortSet = sort !== null;
  const phone = useIsMobile();
  const searchRef = useRef<HTMLInputElement>(null);
  const [focus, setFocus] = useState<string | null>(null);

  // Class universes come from the API (cached for the session). A class the API could not
  // supply shows an error state with a Retry, never a stale bundled copy.
  const [loaded, setLoaded] = useState<Partial<Record<ScreenerClass, Universe>>>({});
  const [failed, setFailed] = useState<Partial<Record<ScreenerClass, boolean>>>({});
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let live = true;
    for (const cls of SCREENER_CLASSES) {
      if (loaded[cls] || failed[cls]) continue;
      void getUniverse(cls).then(
        (u) => {
          if (live) setLoaded((prev) => ({ ...prev, [cls]: u }));
        },
        () => {
          if (live) setFailed((prev) => ({ ...prev, [cls]: true }));
        },
      );
    }
    return () => {
      live = false;
    };
  }, [loaded, failed, attempt]);
  const retryUniverse = useCallback(() => {
    setFailed({});
    setAttempt((n) => n + 1);
  }, []);

  const universe = loaded[tab];
  // The heatmap draws the filtered set of at most the largest HEATMAP_LIVE_CAP symbols.
  const tableScan = effectiveUniverseSize(pageSize, universeSize);
  const scanSize =
    heat || plot ? Math.min(tableScan ?? HEATMAP_LIVE_CAP, HEATMAP_LIVE_CAP) : tableScan;
  // A saved group/exchange the universe no longer has falls back to "all".
  const classFilters: ScreenerFilters = useMemo(
    () => (universe ? sanitizeFilters(filters[tab], universe) : filters[tab]),
    [universe, filters, tab],
  );
  const plan = useMemo(
    () =>
      universe
        ? scanPlan(universe.symbols, classFilters, scanSize)
        : { candidates: [], scanned: [] },
    [universe, classFilters, scanSize],
  );
  const scanSymbols = useMemo(() => plan.scanned.map(symbolOf), [plan.scanned]);
  // Extended-hours quotes only when a column needs them (same as the watchlist table).
  const ext = columns.includes('extChangePercent');
  const quotes = useLiveQuotes(scanSymbols, { ext });
  const missing = useQuoteStore((s) => s.missing);

  const setFilters = useCallback(
    (f: ScreenerFilters) =>
      useScreenerPrefs.getState().setFilters(useScreenerPrefs.getState().tab, f),
    [],
  );
  const noFilters = useCallback(
    (): ScreenerFilters => ({
      ...classFilters,
      search: '',
      group: null,
      exchange: null,
      priceMin: null,
      priceMax: null,
      chgMin: null,
      chgMax: null,
      volMin: null,
      volMax: null,
      capMin: null,
    }),
    [classFilters],
  );

  // Persist the fallback so the stored filters match what is shown.
  useEffect(() => {
    if (universe && classFilters !== filters[tab]) setFilters(classFilters);
  }, [universe, classFilters, filters, tab, setFilters]);

  const capKind = universe?.capKind ?? null;
  const quoteBound = hasQuoteFilters(classFilters) || classFilters.capMin !== null;
  const matching = useMemo(
    () => applyLiveFilters(plan.scanned, quotes, classFilters, capKind),
    [plan.scanned, quotes, classFilters, capKind],
  );

  // Freeze the live order while the user is reading: pointer over the rows, the
  // keyboard in the grid, a context menu open, or the Paused toggle.
  const [hold, setHold] = useState({ pointer: false, focus: false });
  const menuOpen = useContextMenuOpen();
  const [manualPause, setManualPause] = useState(false);
  const onHold = useCallback((kind: HoldKind, on: boolean) => {
    setHold((h) => (h[kind] === on ? h : { ...h, [kind]: on }));
  }, []);
  const held = hold.pointer || hold.focus || menuOpen;
  const frozen = manualPause || held;
  const holdReason = menuOpen ? 'menu' : hold.focus ? 'focus' : hold.pointer ? 'pointer' : null;

  // Anything the user changed applies at once; only quote ticks are smoothed.
  const intent = `${tab}|${scanSize}|${sort?.key}:${sort?.dir}|${JSON.stringify(classFilters)}`;
  const [seenIntent, setSeenIntent] = useState(intent);
  const intentChanged = seenIntent !== intent;
  if (intentChanged) setSeenIntent(intent);

  const kept = useStickyRows(matching, symbolOf, {
    resetKey: intent,
    frozen: frozen && !intentChanged,
  });
  const sorted = useMemo(
    () => sortResults(kept, sort, quotes, capKind),
    [kept, sort, quotes, capKind],
  );
  const filtered = useStableOrder(sorted, symbolOf, {
    intervalMs: intentChanged ? 0 : ORDER_INTERVAL_MS,
    frozen: frozen && !intentChanged,
  });

  const pendingQuotes = useMemo(
    () => scanSymbols.some((sym) => !quotes[sym] && !missing[sym]),
    [scanSymbols, quotes, missing],
  );
  const conflicts: RangeFilter[] = invalidRanges(classFilters);
  const conflictText = conflicts.length
    ? t('scr.rangeConflict').replace(
        '{filter}',
        conflicts
          .map((r) =>
            t(r === 'price' ? 'scr.rangePrice' : r === 'chg' ? 'scr.rangeChg' : 'scr.rangeVol'),
          )
          .join(', '),
      )
    : null;

  // A different class invalidates row-derived state.
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- reset on class change
    setFocus(null);
  }, [tab]);

  const rowMenu = useCallback(
    (symbol: string, x: number, y: number) => openRowMenu(symbol, x, y, t),
    [t],
  );

  // Escape stages through: clear filters → clear focus → back to charts.
  const filterCount = useScreenerPrefs((s) => countFilters(s.filters[s.tab]));
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      if (useUiStore.getState().dialog) return;
      const target = e.target as Element | null;
      if (target?.closest?.('[data-own-escape], .io-popover, [data-modal-open]')) return;
      if (filterCount > 0) {
        e.preventDefault();
        useScreenerPrefs
          .getState()
          .setFilters(useScreenerPrefs.getState().tab, { ...EMPTY_FILTERS });
      } else if (focus) {
        e.preventDefault();
        setFocus(null);
      } else {
        useUiStore.getState().closeScreen();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [filterCount, focus, classFilters]);

  // Latest displayed rows for menu actions that outlive a render.
  const filteredRef = useRef(filtered);
  useEffect(() => {
    filteredRef.current = filtered;
  }, [filtered]);

  const exportCsv = useCallback(async () => {
    const rows = filteredRef.current;
    if (!universe || !rows.length) {
      toast(t('scr.exportEmpty'), 'info');
      return;
    }
    const all = useQuoteStore.getState().quotes;
    const quoted = Object.fromEntries(rows.map((s) => [s.symbol, all[s.symbol]]));
    // Displayed (sorted) order, visible columns only.
    const csv = screenerCsv(universe, rows, quoted, columns);
    const result = await downloadBlob(
      new Blob(['\uFEFF' + csv], { type: 'text/csv;charset=utf-8' }),
      screenerCsvFilename(tab),
    );
    if (result === 'saved')
      toast(t('scr.exportDone').replace('{n}', String(rows.length)), 'success');
  }, [universe, columns, tab, t]);

  const addAllTo = useCallback(
    (listId: string) => addAllToList(listId, filteredRef.current.map(symbolOf), t),
    [t],
  );

  const watchlists = useWatchlistStore((s) => s.lists);
  const bulkItems: MenuItem[] = useMemo(() => {
    const lists = sortedLists(watchlists);
    return [
      {
        label: t('scr.addAllWatchlist').replace('{n}', String(filtered.length)),
        icon: ListPlus,
        disabled: filtered.length === 0,
        submenu: lists.length
          ? lists.map((l) => ({ label: l.name, onSelect: () => addAllTo(l.id) }))
          : [{ label: t('scr.noLists'), onSelect: () => commands.execute('watchlist.create') }],
      },
    ];
  }, [watchlists, filtered.length, addAllTo, t]);

  const filterColumns = useMemo(
    () =>
      withConditionColumns<ScreenerColumnId>(columns, activeLive(classFilters), () => true, {
        mcap: universe?.capKind ? 'liveCap' : '',
        chg1d: 'changePercent',
      }),
    [columns, classFilters, universe],
  );

  const startFrom = PRESETS.map((p) => {
    const on = presetOf(sort) === p.id;
    return {
      id: p.id,
      label: t(PRESET_KEYS[p.id]),
      on,
      select: () => useScreenerPrefs.getState().setPreset(on ? null : p.id),
    };
  });
  const snapshot = useSnapshotStatus(status, onRefresh);

  const optionsItems: MenuItem[] = universe
    ? [
        {
          label: t('scr.presets'),
          submenu: startFrom.map((p): MenuItem => ({
            label: p.label,
            checked: p.on,
            onSelect: p.select,
          })),
        },
        {
          label: t('scr.rows'),
          submenu: PAGE_SIZES.map((n): MenuItem => ({
            label: n === null ? t('scr.all') : String(n),
            checked: n === pageSize,
            onSelect: () => useScreenerPrefs.getState().setPageSize(n),
          })),
        },
        {
          label: t('scr.universe'),
          submenu: UNIVERSE_SIZES.map((n): MenuItem => ({
            label:
              n === null ? t('scr.universeAll') : t('scr.universeTop').replace('{n}', String(n)),
            checked: n === universeSize,
            onSelect: () => useScreenerPrefs.getState().setUniverseSize(n),
          })),
        },
        {
          label: t('scr.columns'),
          submenu: SCREENER_ALL_COLUMNS.map((id): MenuItem => ({
            label: scrColumns(universe)[id].title,
            checked: columns.includes(id),
            onSelect: () => useScreenerPrefs.getState().toggleColumn(id),
          })),
        },
        {
          label: t('scr.density'),
          submenu: (
            [
              ['compact', 'scr.densityCompact'],
              ['cozy', 'scr.densityCozy'],
            ] as const
          ).map(([d, key]): MenuItem => ({
            label: t(key),
            checked: density === d,
            onSelect: () => useScreenerPrefs.getState().setDensity(d),
          })),
        },
        {
          label: t('scr.clearSort'),
          disabled: !sortSet,
          onSelect: () => useScreenerPrefs.getState().setSort(null),
        },
      ]
    : [];

  // Axes: the first two live conditions, else size and today's change.
  const [ax, ay] = useMemo(() => {
    const own = activeLive(classFilters);
    const spare = universe?.capKind ? ['mcap', 'chg1d', 'last'] : ['volume', 'chg1d', 'last'];
    const x = own[0] ?? spare[0]!;
    return [
      x,
      own[1] ??
        spare
          .slice(1)
          .concat(spare[0]!)
          .find((id) => id !== x)!,
    ];
  }, [classFilters, universe]);
  const axisDef = (id: string) => ({
    label:
      id === 'mcap'
        ? t(capKind === 'aum' ? 'scr.aum' : 'scr.mcap')
        : id === 'last'
          ? t('scr.f.last')
          : id === 'chg1d'
            ? t('scx.changeToday')
            : t('scr.volume'),
    format: (v: number) =>
      id === 'mcap'
        ? formatValue('money', v)
        : id === 'volume'
          ? formatShort(v)
          : id === 'chg1d'
            ? `${v.toFixed(1)}%`
            : String(Number(v.toPrecision(4))),
  });
  const points: PlotPoint[] = !plot
    ? []
    : filtered.flatMap((s) => {
        const q = quotes[s.symbol];
        const cap =
          (capKind === 'mcap' ? liveCapBillions(q) : null) ?? (s.cap !== undefined ? s.cap : null);
        const value = (id: string) =>
          id === 'mcap'
            ? cap === null
              ? null
              : cap * 1e9
            : ((id === 'last' ? q?.last : id === 'chg1d' ? q?.changePercent : q?.volume) ?? null);
        const [x, y] = [value(ax!), value(ay!)];
        return x === null || y === null
          ? []
          : [
              {
                symbol: s.symbol,
                name: s.name,
                x,
                y,
                size: cap,
                change: q?.changePercent ?? null,
              },
            ];
      });

  const total = universe?.symbols.length ?? 0;
  const universeInfo = !universe
    ? ''
    : plan.candidates.length < total
      ? plan.scanned.length < plan.candidates.length
        ? t('scr.scanInfoFiltered')
            .replace('{n}', String(plan.scanned.length))
            .replace('{matches}', String(plan.candidates.length))
            .replace('{total}', String(total))
        : t('scr.matchInfoAll')
            .replace('{matches}', String(plan.candidates.length))
            .replace('{total}', String(total))
      : scanSize === null
        ? t('scr.universeInfoAll').replace('{total}', String(total))
        : t('scr.universeInfo')
            .replace('{n}', String(Math.min(scanSize, total)))
            .replace('{total}', String(total));

  const universeField = (
    <UniversePicker
      value={{ kind: 'class', cls: tab }}
      onPick={(u) => {
        if (u.kind === 'class') useScreenerPrefs.getState().setTab(u.cls);
      }}
      loaded={loaded}
      lists={[]}
      serverMode={false}
    />
  );

  const strip = (
    <ScanStrip
      cls={tab}
      scanSymbols={scanSymbols}
      universeInfo={universeInfo}
      sortLive={!frozen}
      manualPause={manualPause}
      holdReason={holdReason}
      onTogglePause={() => setManualPause((p) => !p)}
      loading={scanSymbols.every((s) => !quotes[s])}
    />
  );

  return (
    <div className="scr-root" role="region" aria-label={t('scr.title')} data-testid="scr-root">
      <ScreenerHeader
        onBack={() => useUiStore.getState().closeScreen()}
        onExportCsv={() => void exportCsv()}
        extraItems={[
          { type: 'separator' },
          ...snapshot.items,
          ...bulkItems,
          { type: 'separator' },
          ...optionsItems,
        ]}
        detailOpen={detailOpen}
        onToggleDetail={() => useScreenerPrefs.getState().setDetailOpen(!detailOpen)}
        view={view}
        onViewChange={(v) => useScreenerPrefs.getState().setView(v)}
        status={snapshot.note}
        {...(universe
          ? { count: { text: t('scx.match', { n: filtered.length, m: plan.scanned.length }) } }
          : {})}
      />
      {universe ? (
        <div className={`scr-main${detailOpen ? '' : ' no-detail'}`}>
          <ClientRecipe
            universe={universe}
            filters={classFilters}
            onFilters={setFilters}
            scanned={plan.scanned}
            quotes={quotes}
            matches={filtered.length}
            searchRef={searchRef}
            universeField={universeField}
            presets={startFrom}
          />
          <div className="scr-results">
            {plot ? (
              <ScreenerPlot
                points={points}
                x={axisDef(ax!)}
                y={axisDef(ay!)}
                total={filtered.length}
                focus={focus}
                onFocus={setFocus}
                onOpen={openInChart}
                loading={scanSymbols.every((s) => !quotes[s])}
              />
            ) : heat ? (
              <ScreenerHeatmap
                universe={universe}
                rows={filtered}
                quotes={quotes}
                groupBy={groupBy}
                onGroupBy={(by) => useScreenerPrefs.getState().setGroupBy(by)}
                focus={focus}
                onFocus={setFocus}
                onOpen={openInChart}
                onMenu={rowMenu}
                loading={scanSymbols.every((s) => !quotes[s])}
                liveCount={scanSymbols.length}
              />
            ) : (
              <ResultsTable
                universe={universe}
                rows={filtered}
                quotes={quotes}
                missing={missing}
                loadingQuotes={quoteBound && pendingQuotes}
                conflict={conflictText}
                onHold={onHold}
                columns={filterColumns}
                sort={sort}
                pageSize={pageSize}
                density={density}
                focus={focus}
                onFocus={setFocus}
                onOpen={openInChart}
                onMenu={rowMenu}
                searchRef={searchRef}
                onClearFilters={() => setFilters(noFilters())}
                summary={strip}
                groupBy={groupBy}
                onGroupBy={(by) => useScreenerPrefs.getState().setGroupBy(by)}
              />
            )}
            {heat ? <div className="scr-foot">{strip}</div> : null}
          </div>
          {detailOpen || phone ? (
            <ScreenerDetail
              symbol={focus}
              universe={universe}
              onOpen={openInChart}
              onClose={() => setFocus(null)}
            />
          ) : null}
        </div>
      ) : failed[tab] ? (
        <>
          <div className="scr-toolbar">{universeField}</div>
          <div className="scr-loading" role="alert" data-testid="scr-universe-error">
            <ChartLine size={34} strokeWidth={1.1} aria-hidden="true" />
            <div className="scr-empty-title">{t('scr.universeUnavailable')}</div>
            <div className="scr-empty-text">
              {t('scr.classLabel').replace('{class}', CLASS_LABEL[tab])}
            </div>
            <button type="button" className="io-btn scr-empty-btn" onClick={retryUniverse}>
              {t('scr.universeRetry')}
            </button>
          </div>
        </>
      ) : (
        <>
          <div className="scr-toolbar">{universeField}</div>
          <div className="scr-loading" aria-live="polite">
            <ChartLine size={34} strokeWidth={1.1} aria-hidden="true" />
            <div className="scr-empty-title">{t('scr.loading')}</div>
            <div className="scr-empty-text">
              {t('scr.classLabel').replace('{class}', CLASS_LABEL[tab])}
            </div>
          </div>
        </>
      )}
    </div>
  );
}
