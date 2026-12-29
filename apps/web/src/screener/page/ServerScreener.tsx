import { ListPlus } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { errorMessage } from '../../api/client';
import {
  HEATMAP_SCAN_FIELDS,
  ScreenerHeatmap,
  liveHeatmapSymbols,
} from '../../heatmap/ScreenerHeatmap';
import { HEATMAP_LIVE_CAP } from '../../heatmap/metrics';
import { useT } from '../../i18n';
import { downloadBlob } from '../../persist/layouts';
import { useLiveQuotes } from '../../quotes/hooks';
import { useQuoteStore } from '../../quotes/store';
import { useUiStore } from '../../store/ui';
import type { MenuItem } from '../../ui/Menu';
import { toast } from '../../ui/Toast';
import { useIsMobile } from '../../ui/useMediaQuery';
import { useStableOrder } from '../../ui/useStableOrder';
import { sortedLists } from '../../watchlist/model';
import { useWatchlistStore } from '../../watchlist/store';
import { commands } from '../../commands/registry';
import { sortResults } from '../model';
import { FormulaColumnDialog } from '../rules/FormulaColumnDialog';
import { ScriptColumnsDialog } from '../rules/ScriptColumnsDialog';
import { fieldLabel, parseGroup, serializeGroup, toRequest, type EditGroup } from '../rules/rules';
import { serverScreenerCsv, screenerCsvFilename } from '../screenerCsv';
import { useScreenerPrefs } from '../screenerPrefs';
import { MAX_LIMIT, refreshFields, scanAll, scanErrorDetail, scanKey } from '../server/api';
import {
  fieldColumnDef,
  formulaColumnDef,
  formulaText,
  scriptColumnDef,
  serverColumnDefs,
} from '../server/columnDefs';
import {
  columnSortField,
  firstDir,
  formulaOfColumn,
  isFormulaColumn,
  MAX_FORMULA_COLUMNS,
  LIVE_SORT_FIELDS,
  requestFields,
  SERVER_ALL_COLUMNS,
  SERVER_PAGE_SIZES,
} from '../server/columns';
import { useFields, useLists, usePresets, useScan } from '../server/hooks';
import {
  deadScriptIds,
  isScriptFieldId,
  listScriptColumns,
  outdatedUsedIds,
  watchScriptColumns,
} from '../server/scriptColumns';
import { DEFAULT_SORT, specKey } from '../server/spec';
import type { ScanRequest, ScreenSpec, StatusResponse } from '../server/types';
import { getUniverse } from '../universe';
import { SCREENER_CLASSES, type ScreenerClass, type Universe } from '../universe/types';
import { addAllToList, openInChart, openRowMenu } from './actions';
import { ResultsTable } from './ResultsTable';
import { SavedScreensMenu } from './SavedScreensMenu';
import { withConditionColumns } from './conditionColumns';
import { ScreenerPlot, type PlotPoint } from '../plot/ScreenerPlot';
import { fieldsOfDraft, formatValue } from '../recipe/conditions';
import { histogramFields, ServerRecipe } from '../recipe/ServerRecipe';
import { ScanStrip } from './ScanStrip';
import { ScreenerDetail } from './ScreenerDetail';
import { ScreenerHeader } from './ScreenerHeader';
import { useSnapshotStatus } from './snapshotStatus';
import { shortDay } from '../server/mode';
import { UniversePicker } from './UniversePicker';
import { useHold } from './useHold';

/** The live order commits at most this often (ms). */
const ORDER_INTERVAL_MS = 1500;
const symbolOf = (s: { symbol: string }): string => s.symbol;

interface Props {
  status: StatusResponse;
  onRefresh: () => void;
}

/**
 * Server-mode screener: rules and sorting run on the server snapshot (`POST /screener/scan`,
 * DB only), the table pages through the answer, and live quotes are subscribed for the
 * visible page only and overlay the snapshot's last / change / volume.
 */
export function ServerScreener({ status, onRefresh }: Props) {
  const t = useT();
  const draft = useScreenerPrefs((s) => s.draft);
  const page = useScreenerPrefs((s) => s.page);
  const pageSize = useScreenerPrefs((s) => s.pageSize);
  const serverColumns = useScreenerPrefs((s) => s.serverColumns);
  const formulaLabels = useScreenerPrefs((s) => s.formulaLabels);
  const [fxColumnOpen, setFxColumnOpen] = useState(false);
  const [scriptsOpen, setScriptsOpen] = useState(false);
  const openScripts = useCallback(() => setScriptsOpen(true), []);
  const density = useScreenerPrefs((s) => s.density);
  const detailOpen = useScreenerPrefs((s) => s.detailOpen);
  const activeScreenId = useScreenerPrefs((s) => s.activeScreenId);
  const view = useScreenerPrefs((s) => s.view);
  const groupBy = useScreenerPrefs((s) => s.groupBy);
  const heat = view === 'heatmap';
  const plot = view === 'plot';
  const watchlists = useWatchlistStore((s) => s.lists);
  const phone = useIsMobile();
  const searchRef = useRef<HTMLInputElement>(null);
  const [focus, setFocus] = useState<string | null>(null);

  const tableLimit = Math.min(pageSize ?? MAX_LIMIT, MAX_LIMIT);
  // Heatmap and plot draw one result set: the server's largest answer, never a page of it.
  const whole = heat || plot;
  const limit = whole ? MAX_LIMIT : tableLimit;
  const { fields, failed: fieldsFailed } = useFields(true);
  const presets = usePresets(true);
  const lists = useLists(true);

  // Class universes: tab counts and the offline name lookup.
  const [loaded, setLoaded] = useState<Partial<Record<ScreenerClass, Universe>>>({});
  useEffect(() => {
    let live = true;
    for (const cls of SCREENER_CLASSES) {
      void getUniverse(cls).then(
        (u) => {
          if (live) setLoaded((prev) => (prev[cls] ? prev : { ...prev, [cls]: u }));
        },
        () => undefined,
      );
    }
    return () => {
      live = false;
    };
  }, []);

  // ---- rules: the draft keeps incomplete rows; only complete ones reach the prefs / scan.
  const [rb, setRb] = useState<EditGroup>(() =>
    parseGroup(useScreenerPrefs.getState().draft.filter),
  );
  const editRules = useCallback((next: EditGroup) => {
    setRb(next);
    useScreenerPrefs.getState().setDraftFilter(serializeGroup(next));
  }, []);
  const loadSpec = useCallback((spec: ScreenSpec, id: string | null) => {
    useScreenerPrefs.getState().applySpec(spec, id);
    setRb(parseGroup(spec.filter));
    setFocus(null);
  }, []);

  const built = useMemo(() => (fields ? toRequest(rb, fields) : null), [rb, fields]);
  const filter = built ? built.filter : fieldsFailed ? serializeGroup(rb) : undefined;
  // Script fields the server can scan now; columns and sorts on others are left out.
  const scriptFields = useMemo(
    () => (fields ?? []).filter((f) => f.category === 'script'),
    [fields],
  );
  const live = useMemo(
    () => new Set(scriptFields.filter((f) => f.available).map((f) => f.id)),
    [scriptFields],
  );
  const scanSort =
    isScriptFieldId(draft.sort.field) && !live.has(draft.sort.field) ? DEFAULT_SORT : draft.sort;
  // Drop a deleted column from the stored view (rules keep it and say so).
  useEffect(() => {
    if (!fields) return;
    const dead = deadScriptIds(serverColumns, fields);
    if (dead.length) useScreenerPrefs.getState().dropServerColumns(dead);
    if (deadScriptIds([draft.sort.field], fields).length)
      useScreenerPrefs.getState().setDraftSort({ ...DEFAULT_SORT });
  }, [fields, serverColumns, draft.sort.field]);
  // Filtered fields are requested and shown as columns, on top of the chosen ones.
  const filtered = useMemo(
    () => fieldsOfDraft(rb).filter((id) => fields?.some((f) => f.id === id && f.available)),
    [rb, fields],
  );
  // Plot axes: the first two numeric conditions, else size and last month.
  const axes = useMemo((): [string, string] => {
    const own = histogramFields(rb, fields ?? []);
    const has = (id: string) => !!fields?.some((f) => f.id === id && f.available);
    const spare = [has('mcap') ? 'mcap' : 'avgDollarVol30', 'perf1m', 'chg1d'];
    const x = own[0] ?? spare[0]!;
    const y =
      own[1] ??
      spare
        .slice(1)
        .concat(spare[0]!)
        .find((id) => id !== x)!;
    return [x, y];
  }, [rb, fields]);
  const req = useMemo<ScanRequest | null>(() => {
    if (filter === undefined || built?.blocking) return null;
    return {
      universe: draft.universe,
      filter,
      sort: scanSort,
      limit,
      offset: whole ? 0 : page * limit,
      fields: [
        ...new Set([
          ...requestFields(
            serverColumns.filter((c) => !isScriptFieldId(c) || live.has(c)),
            scanSort.field,
          ),
          ...filtered.filter((id) => !isScriptFieldId(id) || live.has(id)),
          // Sector grouping and the group aggregates need the sector and market cap.
          ...(heat ? HEATMAP_SCAN_FIELDS : groupBy === 'none' ? [] : ['sector', 'mcap']),
          // Never ask for a field this data source lacks: the scan would refuse.
          ...(plot
            ? [...axes, 'mcap'].filter((id) => fields?.some((f) => f.id === id && f.available))
            : []),
        ]),
      ],
    };
  }, [
    filter,
    built,
    draft.universe,
    scanSort,
    limit,
    page,
    serverColumns,
    live,
    heat,
    plot,
    whole,
    axes,
    filtered,
    fields,
    groupBy,
  ]);
  const scan = useScan(req);
  // With the manager closed, ask slowly after used columns that are not up to date yet.
  const outdated = scriptsOpen
    ? ''
    : outdatedUsedIds(fields ?? [], {
        filter: serializeGroup(rb),
        sort: draft.sort.field,
        columns: serverColumns,
      }).join(' ');
  const retryScan = scan.retry;
  useEffect(() => {
    if (!outdated) return;
    return watchScriptColumns({
      fieldIds: outdated.split(' '),
      load: () => listScriptColumns(),
      onReady: () => {
        refreshFields();
        retryScan();
      },
      doc: document,
    });
  }, [outdated, retryScan]);

  // ---- rows of the visible page
  const data = scan.data;
  const pageRows = useMemo(
    () =>
      (data?.rows ?? []).map((r, i) => ({
        symbol: r.symbol,
        name: r.name,
        group: r.group,
        rank: (data?.offset ?? 0) + i + 1,
        ...(r.exchange ? { exchange: r.exchange } : {}),
      })),
    [data],
  );
  const snap = useMemo(
    () => Object.fromEntries((data?.rows ?? []).map((r) => [r.symbol, r])),
    [data],
  );
  // The plot draws snapshot values only: it subscribes nothing.
  const pageSymbols = useMemo(
    () =>
      heat
        ? liveHeatmapSymbols(pageRows, snap, HEATMAP_LIVE_CAP)
        : plot
          ? []
          : pageRows.map(symbolOf),
    [heat, plot, pageRows, snap],
  );
  const quotes = useLiveQuotes(pageSymbols);
  const missing = useQuoteStore((s) => s.missing);

  // Live overlays may re-order the page when it is sorted by a quote field; the server order
  // otherwise. Same hold / pause rules as the client table.
  const { onHold, manualPause, togglePause, frozen, holdReason } = useHold();
  const liveKey = LIVE_SORT_FIELDS[draft.sort.field];
  const liveSorted = useMemo(
    () =>
      liveKey ? sortResults(pageRows, { key: liveKey, dir: draft.sort.dir }, quotes) : pageRows,
    [pageRows, liveKey, draft.sort.dir, quotes],
  );
  const intent = req ? scanKey(req) : '';
  const [seenIntent, setSeenIntent] = useState(intent);
  const intentChanged = seenIntent !== intent;
  if (intentChanged) setSeenIntent(intent);
  const stable = useStableOrder(liveSorted, symbolOf, {
    intervalMs: intentChanged ? 0 : ORDER_INTERVAL_MS,
    frozen: frozen && !intentChanged,
  });
  const ordered = liveKey ? stable : pageRows;
  const orderedRef = useRef(ordered);
  useEffect(() => {
    orderedRef.current = ordered;
  }, [ordered]);

  const tabCls: ScreenerClass = draft.universe.kind === 'class' ? draft.universe.cls : 'stocks';
  const synthetic: Universe = useMemo(
    () => ({
      cls: tabCls,
      groupLabel: 'sector',
      capKind: 'mcap',
      symbols: pageRows,
      groups: [],
      exchanges: [],
    }),
    [tabCls, pageRows],
  );
  const formulaColumns = useMemo(() => serverColumns.filter(isFormulaColumn), [serverColumns]);
  const columnLabel = useCallback(
    (id: (typeof formulaColumns)[number]) => formulaLabels[id] || formulaOfColumn(id),
    [formulaLabels],
  );
  const scriptLabels = useMemo(
    () => Object.fromEntries(scriptFields.map((f) => [f.id, f.label ?? f.id])),
    [scriptFields],
  );
  const columnDefs = useMemo(() => {
    const defs = serverColumnDefs(synthetic);
    for (const id of formulaColumns) defs[id] = formulaColumnDef(id, columnLabel(id));
    for (const f of scriptFields)
      if (isScriptFieldId(f.id))
        defs[f.id] = {
          ...scriptColumnDef(f.id, scriptLabels[f.id]!),
          mark: f.stale ? t('scr.sc.stale') : undefined,
        };
    for (const f of fields ?? [])
      if (filtered.includes(f.id) && !defs[f.id] && f.id !== 'chg1d' && f.category !== 'meta')
        defs[f.id] = fieldColumnDef(f.id, f.type, fieldLabel(f.id));
    return defs;
  }, [synthetic, formulaColumns, columnLabel, scriptFields, scriptLabels, fields, filtered, t]);
  const shownColumns = useMemo(
    () => withConditionColumns<string>(serverColumns, filtered, (id) => id in columnDefs),
    [serverColumns, filtered, columnDefs],
  );
  const sortFieldOf = useCallback(
    (id: string) => (isScriptFieldId(id) && !live.has(id) ? null : columnSortField(id)),
    [live],
  );

  // ---- sort
  const onSort = useCallback((field: string) => {
    const cur = useScreenerPrefs.getState().draft.sort;
    useScreenerPrefs
      .getState()
      .setDraftSort(
        cur.field !== field
          ? { field, dir: firstDir(field) }
          : { field, dir: cur.dir === 'asc' ? 'desc' : 'asc' },
      );
  }, []);

  // ---- derived text
  const scanError = scan.error
    ? (scanErrorDetail(scan.error)?.message ?? errorMessage(scan.error))
    : null;
  // The header counts matches; the strip only says when snapshot data is missing.
  const partial = data && data.coverage.withSnapshot < data.coverage.universe;
  const universeInfo = partial ? t('scx.withSnapshot', { n: data.coverage.withSnapshot }) : '';
  const count = data
    ? {
        text: t('scx.match', { n: data.total, m: data.coverage.universe }),
        title: partial ? universeInfo : undefined,
      }
    : undefined;

  // ---- actions
  const clearRules = useCallback(() => editRules(parseGroup(null)), [editRules]);
  const exportCsv = useCallback(async () => {
    if (!req) {
      toast(t('scr.exportEmpty'), 'info');
      return;
    }
    try {
      const { universe, filter: f, sort, fields: flds } = req;
      const all = await scanAll({ universe, filter: f, sort, ...(flds ? { fields: flds } : {}) });
      if (!all.rows.length) {
        toast(t('scr.exportEmpty'), 'info');
        return;
      }
      const csv = serverScreenerCsv(all.rows, serverColumns, {
        ...formulaLabels,
        ...scriptLabels,
      });
      const result = await downloadBlob(
        new Blob(['﻿' + csv], { type: 'text/csv;charset=utf-8' }),
        screenerCsvFilename(draft.universe.kind === 'class' ? draft.universe.cls : 'custom'),
      );
      if (result === 'saved')
        toast(
          (all.truncated ? t('scr.srv.exportTruncated') : t('scr.exportDone'))
            .replace('{n}', String(all.rows.length))
            .replace('{total}', String(all.total)),
          'success',
        );
    } catch (e) {
      toast(t('scr.srv.exportFailed').replace('{error}', errorMessage(e)), 'error');
    }
  }, [req, serverColumns, formulaLabels, scriptLabels, draft.universe, t]);

  const bulkItems: MenuItem[] = useMemo(() => {
    const mine = sortedLists(watchlists);
    return [
      {
        label: t('scr.addAllWatchlist').replace('{n}', String(ordered.length)),
        icon: ListPlus,
        disabled: ordered.length === 0,
        submenu: mine.length
          ? mine.map((l) => ({
              label: l.name,
              onSelect: () => addAllToList(l.id, orderedRef.current.map(symbolOf), t),
            }))
          : [{ label: t('scr.noLists'), onSelect: () => commands.execute('watchlist.create') }],
      },
    ];
  }, [watchlists, ordered.length, t]);

  // Escape: leave a recipe field first, then clear focus, then close.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      if (useUiStore.getState().dialog) return;
      // A dialog that swapped its content can leave the focus on the body.
      if (e.target === document.body && document.querySelector('[data-modal-open]')) return;
      const target = e.target as Element | null;
      if (target?.closest?.('[data-own-escape], .io-popover, [data-modal-open]')) return;
      if (target?.closest?.('.scr-recipe input, .scr-recipe select, .rb, .scr-screens')) {
        (target as HTMLElement).blur?.();
        e.preventDefault();
        return;
      }
      if (focus) {
        e.preventDefault();
        setFocus(null);
      } else {
        useUiStore.getState().closeScreen();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [focus]);

  const specNow = specKey(draft);
  const startFrom = presets.map((p) => {
    const spec: ScreenSpec = { ...p.spec, universe: draft.universe };
    const on = specKey(spec) === specNow;
    return {
      id: p.id,
      label: p.name,
      on,
      select: () => loadSpec(on ? { ...spec, filter: null } : spec, null),
    };
  });
  const snapshot = useSnapshotStatus(status, onRefresh);

  // ---- options menu
  const optionsItems: MenuItem[] = [
    ...(startFrom.length
      ? [
          {
            label: t('scr.presets'),
            submenu: startFrom.map((p): MenuItem => ({
              label: p.label,
              checked: p.on,
              onSelect: p.select,
            })),
          },
        ]
      : []),
    {
      label: t('scr.rows'),
      submenu: SERVER_PAGE_SIZES.map((n): MenuItem => ({
        label: String(n),
        checked: n === tableLimit,
        onSelect: () => useScreenerPrefs.getState().setPageSize(n),
      })),
    },
    {
      label: t('scr.columns'),
      submenu: [
        ...SERVER_ALL_COLUMNS.map((id): MenuItem => ({
          label: columnDefs[id]?.title ?? id,
          checked: serverColumns.includes(id),
          onSelect: () => useScreenerPrefs.getState().toggleServerColumn(id),
        })),
        ...scriptFields.map((f): MenuItem => ({
          label: scriptLabels[f.id]!,
          checked: serverColumns.some((c) => c === f.id),
          onSelect: () => {
            if (isScriptFieldId(f.id)) useScreenerPrefs.getState().toggleScriptColumn(f.id);
          },
        })),
        { label: t('scr.sc.menu'), onSelect: openScripts },
        { type: 'separator' },
        // Formula columns: checked while shown; selecting one removes it.
        ...formulaColumns.map((id): MenuItem => ({
          label: columnLabel(id),
          title: `${t('scr.fx.colRemove')}: ${formulaOfColumn(id)}`,
          checked: true,
          onSelect: () => useScreenerPrefs.getState().removeFormulaColumn(id),
        })),
        {
          label: t('scr.fx.colMenu'),
          disabled: formulaColumns.length >= MAX_FORMULA_COLUMNS || !fields,
          title:
            formulaColumns.length >= MAX_FORMULA_COLUMNS
              ? t('scr.fx.colLimit', { n: MAX_FORMULA_COLUMNS })
              : t('scr.fx.colMenuTitle'),
          onSelect: () => setFxColumnOpen(true),
        },
      ],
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
  ];

  const tab = draft.universe.kind === 'class' ? loaded[draft.universe.cls] : undefined;
  const choices = useMemo(
    () => ({ group: tab?.groups ?? [], exchange: tab?.exchanges ?? [] }),
    [tab],
  );
  const groupName = t(
    tab?.groupLabel === 'sector'
      ? 'scr.sector'
      : tab?.groupLabel === 'category'
        ? 'scr.category'
        : 'scr.group',
  );

  const axisDef = (id: string) => {
    const f = fields?.find((x) => x.id === id);
    const type = f?.type ?? 'number';
    return {
      label: f?.label ?? fieldLabel(id),
      format: (v: number) =>
        type === 'money'
          ? formatValue('money', v)
          : type === 'percent'
            ? `${formulaText(Number(v.toFixed(1)))}%`
            : formulaText(Number(v.toFixed(Math.abs(v) >= 100 ? 0 : 1))),
    };
  };
  const points: PlotPoint[] = !plot
    ? []
    : (data?.rows ?? []).flatMap((r) => {
        const [x, y] = [r.values[axes[0]], r.values[axes[1]]];
        const num = (v: unknown) => (typeof v === 'number' ? v : null);
        return typeof x === 'number' && typeof y === 'number'
          ? [
              {
                symbol: r.symbol,
                name: r.name,
                x,
                y,
                size: num(r.values.mcap),
                change: num(r.values.chg1d),
              },
            ]
          : [];
      });

  // The plot draws the snapshot: there are no live quotes to sum up.
  const strip = (
    <ScanStrip
      cls={tabCls}
      scanSymbols={pageSymbols}
      universeInfo={universeInfo}
      sortLive={!frozen}
      manualPause={manualPause}
      holdReason={holdReason}
      onTogglePause={togglePause}
      loading={scan.loading}
    />
  );

  return (
    <div
      className="scr-root"
      role="region"
      aria-label={t('scr.title')}
      data-testid="scr-root"
      data-mode="server"
    >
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
        {...(status.asOf
          ? {
              stamp: {
                text: t('scx.close', { date: shortDay(status.asOf) }),
                title: t('scr.srv.stampTitle').replace('{date}', status.asOf),
              },
            }
          : {})}
        status={snapshot.note}
        {...(count ? { count } : {})}
        save={
          <SavedScreensMenu
            draft={draft}
            columns={serverColumns}
            activeId={activeScreenId}
            presets={presets}
            onLoad={loadSpec}
            onActive={(id) => useScreenerPrefs.getState().setActiveScreen(id)}
          />
        }
      />
      <div className={`scr-main${detailOpen ? '' : ' no-detail'}`}>
        <ServerRecipe
          draft={rb}
          onChange={editRules}
          fields={fields}
          fieldsFailed={fieldsFailed}
          issues={built?.issues ?? []}
          blocking={built?.blocking ?? false}
          universe={draft.universe}
          choices={choices}
          groupName={groupName}
          total={data?.total ?? null}
          onManageScripts={openScripts}
          universeField={
            <UniversePicker
              value={draft.universe}
              onPick={(u) => useScreenerPrefs.getState().setUniverse(u)}
              loaded={loaded}
              lists={lists}
              serverMode
            />
          }
          presets={startFrom}
        />
        <div className="scr-results">
          {plot ? (
            <ScreenerPlot
              points={points}
              x={axisDef(axes[0])}
              y={axisDef(axes[1])}
              total={data?.total ?? 0}
              focus={focus}
              onFocus={setFocus}
              onOpen={openInChart}
              loading={scan.loading}
            />
          ) : heat ? (
            <ScreenerHeatmap
              universe={synthetic}
              rows={pageRows}
              quotes={quotes}
              snap={snap}
              groupBy={groupBy}
              onGroupBy={(by) => useScreenerPrefs.getState().setGroupBy(by)}
              focus={focus}
              onFocus={setFocus}
              onOpen={openInChart}
              onMenu={(symbol, x, y) => openRowMenu(symbol, x, y, t)}
              loading={scan.loading}
              error={scanError}
              onRetry={scan.retry}
              total={data?.total ?? 0}
              liveCount={pageSymbols.length}
            />
          ) : (
            <ResultsTable
              universe={synthetic}
              rows={ordered}
              quotes={quotes}
              missing={missing}
              loadingQuotes={false}
              conflict={null}
              onHold={onHold}
              columns={shownColumns}
              columnDefs={columnDefs}
              server={{
                total: data?.total ?? 0,
                rows: snap,
                sortFieldOf,
                onSort,
                loading: scan.loading,
                error: scanError,
                onRetry: scan.retry,
                pageSizes: SERVER_PAGE_SIZES,
              }}
              sort={{ key: draft.sort.field, dir: draft.sort.dir }}
              pageSize={tableLimit}
              density={density}
              focus={focus}
              onFocus={setFocus}
              onOpen={openInChart}
              onMenu={(symbol, x, y) => openRowMenu(symbol, x, y, t)}
              searchRef={searchRef}
              onClearFilters={clearRules}
              summary={strip}
              groupBy={groupBy}
              onGroupBy={(by) => useScreenerPrefs.getState().setGroupBy(by)}
            />
          )}
          {heat ? <div className="scr-foot">{strip}</div> : null}
          {plot && scanError ? (
            <div className="scr-plot-error" role="alert">
              {t('scr.srv.scanFailed')} {scanError}
              <button type="button" className="io-btn" onClick={scan.retry}>
                {t('scr.srv.retry')}
              </button>
            </div>
          ) : null}
        </div>
        {detailOpen || phone ? (
          <ScreenerDetail
            symbol={focus}
            universe={synthetic}
            onOpen={openInChart}
            onClose={() => setFocus(null)}
          />
        ) : null}
      </div>
      {scriptsOpen ? (
        <ScriptColumnsDialog
          usage={{ filter: serializeGroup(rb), columns: serverColumns, sort: draft.sort.field }}
          onChanged={() => {
            refreshFields();
            scan.retry();
          }}
          onClose={() => setScriptsOpen(false)}
        />
      ) : null}
      {fxColumnOpen && fields ? (
        <FormulaColumnDialog
          fields={fields}
          existing={formulaColumns.map(formulaOfColumn)}
          onAdd={(formula, label) => useScreenerPrefs.getState().addFormulaColumn(formula, label)}
          onClose={() => setFxColumnOpen(false)}
        />
      ) : null}
    </div>
  );
}
