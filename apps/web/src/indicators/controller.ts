// Main-thread side of the indicator worker for one chart: forwards displayed
// bars, mirrors the instance list into the engine (studies) and the worker
// (computation), fetches higher-timeframe series and routes results.
import {
  BRICK_TYPES,
  intervalSeconds,
  isExpressionSymbol,
  lowerBound,
  parseInterval,
  type Bar,
  type BarColumns,
  type ChartEvents,
  type ChartType,
  type DataFeed,
  type FootprintData,
  type SeriesChange,
  type SeriesStore,
  type StudyApi,
  type StudySpec,
  type StudyTarget,
  type SubscribeRequest,
  type SymbolInfo,
  type Unsubscribe,
} from '@tickerglass/engine';
import {
  externalSymbols,
  getIndicator,
  isUserScriptType,
  resolveIndicatorId,
  resolveOutputs,
  coerceInputs,
  optionsHorizonDays,
  usesEvents,
  usesFundamentals,
  usesOptions,
  usesOrderFlow,
  orderFlowVenues,
  type OrderFlowVenues,
  type AnyIndicatorDefinition,
  type BarsEvents,
  type FundamentalsData,
  type InstanceStatus,
  type OptionsTermData,
  type RuntimeContext,
} from '@tickerglass/indicators';
import {
  sourceRefOf,
  studyTitle,
  timeframeMap,
  visibleOnInterval,
  type IndicatorState,
} from './model';
import { BRICK_MESSAGE, ExternalSymbols } from './external';
import { MAX_SCRIPT_INSTANCES_PER_CHART, SCRIPT_INSTANCE_CAP_MESSAGE } from './sandbox/limits';
import { userScriptProblem } from '../scripts/definitions';
import type { EventsResponse } from '../events/api';
import { isBreadthSymbol } from '../breadth/symbol';
import { isLocalSymbol } from '../localdata/symbol';
import { isStatsSymbol } from '../statistics/symbol';
import { isEmptyVolume } from '../statistics/volume';
import type { LoadedOptionsTerm } from './options';
import {
  barAt,
  emptyColumns,
  FlowBarsLoader,
  flowUnavailable,
  type FlowDeps,
} from '../orderflow/flowBars';
import { FootprintFeed } from '../orderflow/footprint';
import type { FromWorker, ToWorker } from './protocol';
import type { StoreApi } from 'zustand/vanilla';
import type { IndicatorRuntimeState } from './store';

/** What the controller needs from the engine chart (Chart implements it). */
export interface ChartHost extends StudyApi {
  readonly store: Pick<
    SeriesStore,
    'length' | 'time' | 'open' | 'high' | 'low' | 'close' | 'volume' | 'bar'
  >;
  readonly symbolInfo: SymbolInfo | null;
  getSymbol(): string;
  getInterval(): string;
  setFootprint?(data: FootprintData | null): void;
  getVisibleTimeRange?(): { from: number; to: number } | null;
  on<K extends keyof ChartEvents>(event: K, fn: (p: ChartEvents[K]) => void): () => void;
}

/** Message port to the worker (a real Worker in the app, in-process in tests). */
export interface WorkerPort {
  post(msg: ToWorker, transfer?: Transferable[]): void;
  /** Worker load/runtime failures are delivered as a fatal `{ type: 'error' }` (no id). */
  listen(fn: (msg: FromWorker) => void): void;
  terminate(): void;
}

export function createIndicatorWorker(): WorkerPort {
  const w = new Worker(new URL('./worker.ts', import.meta.url), {
    type: 'module',
    name: 'indicators',
  });
  return {
    post: (msg, transfer = []) => w.postMessage(msg, transfer),
    listen: (fn) => {
      w.onmessage = (e: MessageEvent<FromWorker>) => fn(e.data);
      w.onerror = (e) => fn({ type: 'error', message: `Indicator worker failed: ${e.message}` });
      w.onmessageerror = () =>
        fn({ type: 'error', message: 'Indicator worker failed: unreadable message' });
    },
    terminate: () => w.terminate(),
  };
}

export interface ControllerOptions {
  chart: ChartHost;
  feed: DataFeed;
  /** The chart's live per-instance state (statuses, panes) the legends read. */
  runtime: StoreApi<IndicatorRuntimeState>;
  worker: WorkerPort;
  /** Coalesces live bars (requestAnimationFrame in the app). */
  schedule?: (fn: () => void) => void;
  /** User-facing errors (toasts in the app). */
  onError?: (message: string) => void;
  /** The engine dropped studies (e.g. their pane was removed); the app removes the instances. */
  onStudiesLost?: (ids: string[]) => void;
  /** Extended hours for timeframe requests. */
  prepost?: () => boolean;
  /** Chart type the app shows (external symbols are unavailable on brick types). Default: candles. */
  chartType?: () => ChartType;
  /** Bumps whenever fetched data must be refetched (replay start/seek/stop). Default: constant. */
  dataEpoch?: () => number;
  /**
   * The symbol's dividends, splits and earnings, for indicators that reset at
   * events (VWAP anchors). Default: none (such indicators get no events).
   */
  loadEvents?: (symbol: string) => Promise<EventsResponse>;
  /**
   * The symbol's financial statements (runtime form, see
   * ./fundamentals.ts), for indicators that declare `usesFundamentals`.
   * Default: none (such indicators keep waiting).
   */
  loadFundamentals?: (symbol: string) => Promise<FundamentalsData | null>;
  /**
   * The symbol's listed-expiry implied volatility within `horizonDays` (see
   * ./options.ts), for indicators that declare `usesOptions`. Rejections show
   * on those instances as "Could not load options data: <message>" (the
   * loader's own messages verbatim). Default: none (such indicators keep waiting).
   */
  loadOptions?: (symbol: string, horizonDays: number) => Promise<LoadedOptionsTerm>;
  /**
   * Order flow history and the live socket, for indicators built on buy and
   * sell volume and the footprint. Default: none (they keep waiting).
   */
  orderFlow?: FlowDeps;
  /** Replay is running (options data does not exist for the past). Default: false. */
  replay?: () => boolean;
  /** Profile the worker (`?perf=1`): performance measures and compute times. Default: off. */
  profile?: boolean;
  /** While profiling: ms the worker spent computing each batch of results. */
  onComputeTime?: (ms: number) => void;
}

interface Applied {
  inputsKey: string;
  title: string;
  outputsKey: string;
  visible: boolean;
  targetKey: string;
  priceScale: StudySpec['priceScale'];
}

interface TfSeries {
  /** The request finished with bars (until then it is in flight). */
  loaded: boolean;
  /** First bar time (meaningful once loaded). */
  first: number;
  /** No older history available. */
  complete: boolean;
  /** The bars sent to the worker, kept current with live bars (resent after a page). */
  bars: BarColumns | null;
  /** An older page is in flight. */
  busy: boolean;
  /** A resync (tail backfill after a live-connection outage) is running / was requested meanwhile. */
  resyncing: boolean;
  resyncAgain: boolean;
  /** Older pages fetched since the chart's series last reset. */
  pages: number;
  unsub: Unsubscribe | null;
}

/** Bars of warm-up requested before the chart's first bar for timeframe series. */
const TF_WARMUP = 300;
/** Bars per timeframe request (the first one and each older page). */
const TF_MAX_BARS = 5000;
/** Older pages per timeframe series and chart reset (bounds requests when history is long). */
const TF_MAX_PAGES = 10;
/** Consecutive resyncs of one series revision before the worker is given up on. */
const MAX_RESYNCS = 3;
/** Options data is refetched this often while the page is visible. */
export const OPTIONS_REFRESH_MS = 5 * 60 * 1000;
/** A partial options answer (some expiries missing) is asked for once more after this long. */
export const OPTIONS_RETRY_MS = 5000;

/** Why options data does not exist for the chart, else null. */
function optionsUnavailableReason(symbol: string, replay: boolean): string | null {
  if (replay) return 'Options data is not available in replay';
  if (isLocalSymbol(symbol)) return 'Options data is not available for imported (LOCAL:) symbols';
  if (isBreadthSymbol(symbol)) return 'Options data is not available for breadth (BREADTH:) series';
  if (isStatsSymbol(symbol)) return 'Options data is not available for economic (STATS:) series';
  if (isExpressionSymbol(symbol)) return 'Options data is not available for symbol expressions';
  return null;
}

const errText = (err: unknown) => (err instanceof Error ? err.message : String(err));

const LOADING_HISTORY = 'Loading history…';

/** "Dec 30, 14:05" in the symbol's timezone. */
function levelsDate(seconds: number, timeZone: string | undefined): string {
  const options: Intl.DateTimeFormatOptions = {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  };
  const date = new Date(seconds * 1000);
  try {
    return date.toLocaleString('en-US', { ...options, ...(timeZone ? { timeZone } : {}) });
  } catch {
    return date.toLocaleString('en-US', options);
  }
}

/**
 * Event times by kind from an events response. Times past the last bar never
 * reset anything (resets happen at bars), so during replay future events have
 * no effect without being clipped here.
 */
export function eventTimesOf(res: EventsResponse): BarsEvents {
  const times = (list: readonly { t: number }[] | undefined) =>
    (list ?? []).map((e) => e.t).filter((t) => typeof t === 'number' && Number.isFinite(t));
  return {
    dividends: times(res.dividends),
    splits: times(res.splits),
    earnings: times(res.earnings),
  };
}

/** Interval in seconds, 0 when the string does not parse. */
export function secondsOf(interval: string): number {
  try {
    return intervalSeconds(parseInterval(interval));
  } catch {
    // Unknown interval strings (e.g. brick-only charts) mean "interval unknown" to indicators.
    return 0;
  }
}

/** Copies of bars `[from, n)` of the columns (the script editor's Check uses the latest ones). */
export function copyColumns(src: ChartHost['store'] | BarColumns, n: number, from = 0): BarColumns {
  return {
    time: src.time.slice(from, n),
    open: src.open.slice(from, n),
    high: src.high.slice(from, n),
    low: src.low.slice(from, n),
    close: src.close.slice(from, n),
    volume: src.volume.slice(from, n),
  };
}

/** Bars `[0, n)` of `older` followed by all of `newer`. */
function concatColumns(older: BarColumns, n: number, newer: BarColumns): BarColumns {
  const join = (a: Float64Array, b: Float64Array) => {
    const out = new Float64Array(n + b.length);
    out.set(a.subarray(0, n));
    out.set(b, n);
    return out;
  };
  return {
    time: join(older.time, newer.time),
    open: join(older.open, newer.open),
    high: join(older.high, newer.high),
    low: join(older.low, newer.low),
    close: join(older.close, newer.close),
    volume: join(older.volume, newer.volume),
  };
}

/**
 * `cols` with everything from `fresh.time[0]` on replaced by `fresh[0, len)`, or
 * null when `fresh` does not connect (empty, or starting after the last bar: a real
 * gap). A `fresh` starting before the first bar replaces everything.
 */
export function replaceTailColumns(
  cols: BarColumns,
  fresh: BarColumns,
  len: number,
): BarColumns | null {
  const n = cols.time.length;
  if (!len) return null;
  const first = fresh.time[0]!;
  if (n && first > cols.time[n - 1]!) return null;
  const keep = lowerBound(cols.time, n, first);
  const join = (a: Float64Array, b: Float64Array) => {
    const out = new Float64Array(keep + len);
    out.set(a.subarray(0, keep));
    out.set(b.subarray(0, len), keep);
    return out;
  };
  return {
    time: join(cols.time, fresh.time),
    open: join(cols.open, fresh.open),
    high: join(cols.high, fresh.high),
    low: join(cols.low, fresh.low),
    close: join(cols.close, fresh.close),
    volume: join(cols.volume, fresh.volume),
  };
}

/** The columns with a live bar applied: same time as the last = update, later = append. */
export function upsertBar(cols: BarColumns, bar: Bar): BarColumns {
  const n = cols.time.length;
  const lastTime = n ? cols.time[n - 1]! : -Infinity;
  if (bar.time < lastTime) return cols;
  const out =
    bar.time === lastTime
      ? cols
      : concatColumns(cols, n, {
          time: Float64Array.of(bar.time),
          open: new Float64Array(1),
          high: new Float64Array(1),
          low: new Float64Array(1),
          close: new Float64Array(1),
          volume: new Float64Array(1),
        });
  const i = out.time.length - 1;
  out.open[i] = bar.open;
  out.high[i] = bar.high;
  out.low[i] = bar.low;
  out.close[i] = bar.close;
  out.volume[i] = bar.volume;
  return out;
}

const buffers = (c: BarColumns): Transferable[] => [
  c.time.buffer,
  c.open.buffer,
  c.high.buffer,
  c.low.buffer,
  c.close.buffer,
  c.volume.buffer,
];

export class IndicatorController {
  private readonly chart: ChartHost;
  private readonly feed: DataFeed;
  private readonly worker: WorkerPort;
  private readonly schedule: (fn: () => void) => void;
  private readonly onError: (message: string) => void;
  private list: readonly IndicatorState[] = [];
  private readonly applied = new Map<string, Applied>();
  /**
   * Applied script instances whose definition went away (script deleted or
   * broken): the router stopped their sandbox, so they hold no cap slot.
   */
  private readonly stalled = new Set<string>();
  private hidden = false;
  /** The symbol last shown was a statistic, where the Volume indicator is hidden. */
  private onStatistic = false;
  private sentRevision = -1;
  private symbol: string | null = null;
  private interval: string | null = null;
  private tfMapKey = '';
  private tfMap: Record<string, string> = {};
  private contextKey = '';
  /** In a reset: the context goes with the bars, not on its own. */
  private deferContext = false;
  private required: string[] = [];
  private readonly tfSeries = new Map<string, TfSeries>();
  private readonly external: ExternalSymbols;
  private dataEpoch = 0;
  private prepost: boolean;
  /** External symbols that failed to load, with the message. */
  private readonly symbolProblems = new Map<string, string>();
  private pending = new Map<number, Bar>();
  private flushQueued = false;
  private offs: (() => void)[] = [];
  private destroyed = false;
  /** `bars` messages posted (the worker echoes its count in resync). */
  private barsSent = 0;
  /** Resyncs of the current revision since a live bar last applied cleanly. */
  private resyncs = 0;
  /** A fatal worker error was reported: no more resyncs, no repeated toasts. */
  private failed = false;
  /** Symbol whose events are loaded or loading (null: none requested). */
  private eventsSymbol: string | null = null;
  /** Its events once loaded (sent with the context). */
  private events: BarsEvents | null = null;
  /** Bumped per events request; stale responses are dropped. */
  private eventsToken = 0;
  /** Symbol whose statements are loaded or loading (null: none requested). */
  private fundamentalsSymbol: string | null = null;
  /** Its statements once loaded (sent with the context). */
  private fundamentals: FundamentalsData | null = null;
  /** Bumped per statements request; stale responses are dropped. */
  private fundamentalsToken = 0;
  /** Why the statements fetch last failed (null: no failure); shown on the reading instances. */
  private fundamentalsProblem: string | null = null;
  /** Symbol and unavailability the options data was requested for (null: none requested). */
  private optionsKey: string | null = null;
  /** Horizon (days) requested for `optionsKey`. */
  private optionsHorizon = 0;
  /** The term structure once loaded (sent with the context). */
  private options: OptionsTermData | null = null;
  /** Bumped per options request and drop; stale responses and timers are dropped. */
  private optionsToken = 0;
  /** Why the options data is missing (null: no problem); shown on the reading instances. */
  private optionsProblem: string | null = null;
  private optionsTimer: ReturnType<typeof setTimeout> | null = null;
  /** Bars of the sent series the worker has (flow columns cover exactly these). */
  private sentLength = 0;
  /** `symbol|interval` the order flow loaders belong to. */
  private flowKey = '';
  /** One history loader per set of exchanges, shared by the instances that use it. */
  private readonly flows = new Map<OrderFlowVenues, FlowBarsLoader>();
  /** Sets of exchanges the shown instances read, with what was last posted for each. */
  private flowNeeds = new Map<OrderFlowVenues, FlowBarsLoader | null>();
  private footprint: FootprintFeed | null = null;
  /** Why order flow cannot exist for what the chart shows. */
  private flowBlocked: string | null = null;

  constructor(private readonly opts: ControllerOptions) {
    this.chart = opts.chart;
    this.feed = opts.feed;
    this.worker = opts.worker;
    this.schedule = opts.schedule ?? ((fn) => queueMicrotask(fn));
    this.onError = opts.onError ?? ((m) => console.error(m));
    this.external = new ExternalSymbols({
      chart: this.chart,
      feed: this.feed,
      post: (msg, transfer) => this.worker.post(msg, transfer),
      schedule: this.schedule,
      chartType: opts.chartType ?? (() => 'candles'),
      prepost: () => this.opts.prepost?.() ?? false,
      dataEpoch: () => this.opts.dataEpoch?.() ?? 0,
      onProblem: (symbol, message) => this.onSymbolProblem(symbol, message),
    });
    this.worker.listen((msg) => this.onMessage(msg));
    if (opts.profile) this.worker.post({ type: 'profile', on: true });
    this.offs.push(
      this.chart.on('seriesChange', (c) => this.onSeriesChange(c)),
      this.chart.on('paneRemoved', () => this.onPaneRemoved()),
      this.chart.on('studiesCleared', (e) => this.onStudiesCleared(e.ids)),
      this.chart.on('visibleRangeChange', () => {
        this.footprint?.sync();
        this.updateFlowNotes();
      }),
    );
    this.interval = this.chart.getInterval();
    this.prepost = opts.prepost?.() ?? false;
    this.sendContext();
    if (this.chart.store.length) {
      this.sendBars(this.chart.seriesRevision);
      this.external.reset(this.chart.seriesRevision);
    }
  }

  destroy(): void {
    this.destroyed = true;
    this.offs.forEach((off) => off());
    this.offs = [];
    for (const s of this.tfSeries.values()) s.unsub?.();
    this.tfSeries.clear();
    this.external.destroy();
    this.dropOptions();
    this.dropFlows();
    this.worker.terminate();
    this.opts.runtime.setState({ status: {}, panes: {} });
  }

  /** Global "hide indicators" (left toolbar hide button). */
  setHidden(hidden: boolean): void {
    if (hidden === this.hidden) return;
    this.hidden = hidden;
    this.sync(this.list);
  }

  /** Mirror the store's instance list into the engine and the worker. */
  sync(input: readonly IndicatorState[]): void {
    if (this.destroyed) return;
    // Last resort: an instance that still carries a renamed built-in's old id.
    const list = input.some((i) => resolveIndicatorId(i.type) !== i.type)
      ? input.map((i) => ({ ...i, type: resolveIndicatorId(i.type) }))
      : input;
    this.list = list;
    const ids = new Set(list.map((i) => i.id));
    for (const id of [...this.applied.keys()]) {
      if (ids.has(id)) continue;
      this.applied.delete(id);
      this.stalled.delete(id);
      this.worker.post({ type: 'remove', id });
      this.engine(() => this.chart.removeStudy(id));
      this.forget(id);
    }
    this.sendTimeframeMap(false);
    // Script instances already running keep their slot; others (new, or whose
    // definition just came back) start only while fewer than the cap run.
    let scripts = 0;
    for (const inst of list)
      if (
        isUserScriptType(inst.type) &&
        getIndicator(inst.type) &&
        this.applied.has(inst.id) &&
        !this.stalled.has(inst.id)
      )
        scripts++;
    for (const inst of list) {
      const def = getIndicator(inst.type);
      if (!def) {
        // Its sandbox is stopped: no slot while the definition is gone.
        if (this.applied.has(inst.id)) this.stalled.add(inst.id);
        const problem = userScriptProblem(inst.type);
        // A user script before the scripts are loaded: no error, the load syncs again.
        if (problem === undefined && isUserScriptType(inst.type)) {
          this.clearStatus(inst.id);
          continue;
        }
        this.setStatus(inst.id, {
          state: 'error',
          message: problem ?? `Unknown indicator "${inst.type}"`,
        });
        continue;
      }
      const prev = this.applied.get(inst.id);
      if (isUserScriptType(inst.type) && (!prev || this.stalled.has(inst.id))) {
        if (scripts >= MAX_SCRIPT_INSTANCES_PER_CHART) {
          if (prev) {
            // Its definition came back with no slot free: take it off the chart (and
            // the router), so a later sync adds it afresh once there is room.
            this.applied.delete(inst.id);
            this.stalled.delete(inst.id);
            this.worker.post({ type: 'remove', id: inst.id });
            this.engine(() => this.chart.removeStudy(inst.id));
          }
          this.setStatus(inst.id, { state: 'error', message: SCRIPT_INSTANCE_CAP_MESSAGE });
          continue;
        }
        scripts++;
        this.stalled.delete(inst.id);
      }
      const next = this.describe(inst, def);
      if (!prev) {
        this.add(inst, def, next);
        continue;
      }
      if (next.inputsKey !== prev.inputsKey)
        this.worker.post({ type: 'setInputs', id: inst.id, inputs: inst.inputs });
      if (next.title !== prev.title || next.outputsKey !== prev.outputsKey) {
        const outputs = resolveOutputs(def, inst.inputs, inst.styles);
        this.engine(() => this.chart.updateStudySpec(inst.id, { title: next.title, outputs }));
      }
      if (next.visible !== prev.visible)
        this.engine(() => this.chart.setStudyVisible(inst.id, next.visible));
      if (next.targetKey !== prev.targetKey) {
        const target = this.target(inst, def);
        this.engine(() => this.setPane(inst.id, this.chart.moveStudy(inst.id, target)));
      }
      if (next.priceScale !== prev.priceScale)
        this.engine(() => this.chart.updateStudySpec(inst.id, { priceScale: next.priceScale }));
      this.applied.set(inst.id, next);
    }
    this.ensureEvents();
    this.ensureFundamentals();
    this.ensureOptions();
    this.ensureFlow();
  }

  // ------------------------------------------------------------- instances

  private lookup = (id: string) => this.list.find((i) => i.id === id);

  private describe(inst: IndicatorState, def: AnyIndicatorDefinition): Applied {
    return {
      inputsKey: JSON.stringify(inst.inputs),
      title: studyTitle(def, inst.inputs, this.lookup),
      outputsKey: JSON.stringify(resolveOutputs(def, inst.inputs, inst.styles)),
      visible: this.effectiveVisible(inst),
      targetKey: inst.placement,
      priceScale: this.priceScale(inst, def),
    };
  }

  /**
   * 'none' (own scale at the bottom of the pane, like a volume
   * overlay) for volume-scaled studies in the price pane and for studies that
   * plot them (e.g. an SMA on Volume), so they never squash the price scale.
   */
  private priceScale(inst: IndicatorState, def: AnyIndicatorDefinition): StudySpec['priceScale'] {
    // The pane it is in, or goes to when added or its placement changed.
    const placed = this.applied.get(inst.id)?.targetKey === inst.placement;
    const target = this.target(inst, def);
    const paneId = placed
      ? this.opts.runtime.getState().panes[inst.id]
      : 'paneId' in target
        ? target.paneId
        : null;
    if (paneId !== 'main') return 'pane';
    let cur: IndicatorState | undefined = inst;
    let d: AnyIndicatorDefinition | undefined = def;
    // Bounded: validateInstances rejects source cycles.
    for (let depth = 0; cur && d && depth <= this.list.length; depth++) {
      const format = d.format ?? 'inherit';
      if (format === 'volume') return 'none';
      if (format !== 'inherit') return 'pane';
      const ref = sourceRefOf(cur);
      cur = ref ? this.lookup(ref.instanceId) : undefined;
      d = cur ? getIndicator(cur.type) : undefined;
    }
    return 'pane';
  }

  private effectiveVisible(inst: IndicatorState): boolean {
    return (
      !this.hidden &&
      inst.visible &&
      !isEmptyVolume(this.chart.getSymbol(), inst) &&
      visibleOnInterval(inst.visibility, this.chart.getInterval())
    );
  }

  private target(inst: IndicatorState, def: AnyIndicatorDefinition): StudyTarget {
    const own: StudyTarget = { newPane: { id: `pane-${inst.id}` } };
    if (inst.placement === 'main') return { paneId: 'main' };
    if (inst.placement === 'own') return own;
    const ref = sourceRefOf(inst);
    const srcPane = ref ? this.opts.runtime.getState().panes[ref.instanceId] : undefined;
    if (srcPane) return { paneId: srcPane };
    return def.overlay ? { paneId: 'main' } : own;
  }

  private add(inst: IndicatorState, def: AnyIndicatorDefinition, next: Applied): void {
    const format = def.format ?? 'inherit';
    const spec: StudySpec = {
      id: inst.id,
      title: next.title,
      target: this.target(inst, def),
      outputs: resolveOutputs(def, inst.inputs, inst.styles),
      format,
      precision: def.precision ?? null,
      scaleRange: def.scaleRange ? { ...def.scaleRange } : null,
      priceScale: next.priceScale,
      visible: next.visible,
    };
    const ok = this.engine(() => this.setPane(inst.id, this.chart.addStudy(spec)));
    if (!ok) {
      this.setStatus(inst.id, { state: 'error', message: 'Could not add to the chart' });
      return;
    }
    this.applied.set(inst.id, next);
    this.worker.post({ type: 'add', spec: { id: inst.id, type: inst.type, inputs: inst.inputs } });
  }

  /** Run an engine call; report failures instead of breaking the sync loop. */
  private engine(fn: () => void): boolean {
    try {
      fn();
      return true;
    } catch (err) {
      this.onError(`Chart: ${errText(err)}`);
      return false;
    }
  }

  private setPane(id: string, paneId: string): void {
    this.opts.runtime.setState((s) => ({ panes: { ...s.panes, [id]: paneId } }));
  }

  private setStatus(id: string, status: InstanceStatus): void {
    this.opts.runtime.setState((s) => ({ status: { ...s.status, [id]: status } }));
  }

  private clearStatus(id: string): void {
    if (!(id in this.opts.runtime.getState().status)) return;
    this.opts.runtime.setState((s) => {
      const { [id]: _s, ...status } = s.status;
      return { status };
    });
  }

  private forget(id: string): void {
    this.opts.runtime.setState((s) => {
      const { [id]: _s, ...status } = s.status;
      const { [id]: _p, ...panes } = s.panes;
      return { status, panes };
    });
  }

  private onPaneRemoved(): void {
    const panes: Record<string, string> = {};
    for (const s of this.chart.getStudies()) panes[s.id] = s.paneId;
    this.opts.runtime.setState({ panes });
    const lost = [...this.applied.keys()].filter((id) => !(id in panes));
    if (!lost.length) return;
    for (const id of lost) {
      this.applied.delete(id);
      this.worker.post({ type: 'remove', id });
    }
    this.opts.onStudiesLost?.(lost);
  }

  /** setState dropped the engine's studies: re-add them from the instance list. */
  private onStudiesCleared(ids: string[]): void {
    if (this.destroyed) return;
    for (const id of ids) {
      if (!this.applied.delete(id)) continue;
      this.worker.post({ type: 'remove', id });
    }
    this.sync(this.list);
  }

  // ------------------------------------------------------------------ bars

  private onSeriesChange(c: SeriesChange): void {
    if (this.destroyed) return;
    // A prepend shifts every index: the worker needs the whole series again.
    if (c.kind === 'reset' || c.kind === 'prepend') {
      this.onReset(c.revision);
      return;
    }
    // Bars of a series the worker never received would land on wrong indices.
    if (c.revision !== this.sentRevision) return;
    const bar = this.chart.store.bar(c.index);
    if (!bar) return;
    this.pending.set(c.index, bar);
    if (this.flushQueued) return;
    this.flushQueued = true;
    this.schedule(() => this.flush());
  }

  private flush(): void {
    this.flushQueued = false;
    if (this.destroyed) return;
    const pending = this.pending;
    this.pending = new Map();
    const indices = [...pending.keys()].sort((a, b) => a - b);
    // External bars first: the worker waits when the chart is ahead of them.
    if (indices.length) this.external.onBars(indices[0]!);
    for (const index of indices)
      this.worker.post({
        type: 'bar',
        revision: this.sentRevision,
        index,
        bar: pending.get(index)!,
      });
    if (!indices.length) return;
    this.sentLength = Math.max(this.sentLength, indices[indices.length - 1]! + 1);
    for (const venues of this.flowNeeds.keys()) this.postFlow(venues, indices[0]!);
    this.footprint?.sync();
  }

  private onReset(revision: number): void {
    const symbol = this.chart.getSymbol();
    const interval = this.chart.getInterval();
    if (this.symbol !== null && symbol !== this.symbol) {
      this.worker.post({ type: 'clear' });
      this.dropTimeframes();
    }
    // The new symbol's events go out with a later context; the old ones are dropped now.
    if (this.eventsSymbol !== null && this.eventsSymbol !== symbol) this.dropEvents();
    this.ensureEvents();
    // Same for its financial statements.
    if (this.fundamentalsSymbol !== null && this.fundamentalsSymbol !== symbol)
      this.dropFundamentals();
    this.ensureFundamentals();
    // And its options data (replay starting or stopping changes what exists); its context goes
    // with the bars below.
    this.deferContext = true;
    try {
      this.ensureOptions();
    } finally {
      this.deferContext = false;
    }
    const epoch = this.opts.dataEpoch?.() ?? 0;
    if (epoch !== this.dataEpoch) {
      // Replay started, seeked or stopped: timeframe series hold stale (or future) data.
      this.dataEpoch = epoch;
      this.dropTimeframes();
    }
    const prepost = this.opts.prepost?.() ?? false;
    if (prepost !== this.prepost) {
      // Timeframe series hold the other session's bars.
      this.prepost = prepost;
      this.dropTimeframes();
    }
    this.symbol = symbol;
    const statistic = isStatsSymbol(symbol);
    if (statistic !== this.onStatistic) {
      this.onStatistic = statistic;
      this.deferContext = true;
      try {
        this.sync(this.list);
      } finally {
        this.deferContext = false;
      }
    }
    if (interval !== this.interval) {
      this.interval = interval;
      this.dropTimeframes();
      this.deferContext = true;
      try {
        this.sendTimeframeMap(true);
      } finally {
        this.deferContext = false;
      }
      // Per-interval visibility (the context goes with the bars below).
      this.deferContext = true;
      try {
        this.sync(this.list);
      } finally {
        this.deferContext = false;
      }
    }
    // With the bars (not before them), so period-anchored indicators compute once,
    // with the right timezone, instead of first on the old bars.
    // Loaders of the old symbol or interval go before the new bars are answered.
    this.ensureFlow();
    this.sendBars(revision, this.takeContext());
    this.external.reset(revision);
    // Older bars may have appeared (history paging).
    for (const loader of this.flows.values()) loader.sync();
    this.footprint?.sync();
    this.applyProblems();
    for (const tf of this.required) this.ensureTimeframe(tf);
  }

  private sendBars(revision: number, context: RuntimeContext | null = null): void {
    this.pending.clear();
    if (revision !== this.sentRevision) this.resyncs = 0;
    this.sentRevision = revision;
    this.barsSent++;
    this.symbol ??= this.chart.getSymbol();
    const bars = copyColumns(this.chart.store, this.chart.store.length);
    this.sentLength = bars.time.length;
    // Aligned by index, so every new series needs the order flow again, in the same message:
    // results computed with the old alignment would show for a moment.
    const transfer = buffers(bars);
    const flows = [...this.flowNeeds.keys()].map((venues) => {
      const columns =
        this.flows.get(venues)?.columns(0, bars.time.length) ?? emptyColumns(bars.time.length);
      transfer.push(columns.buy.buffer, columns.sell.buffer, columns.coverage.buffer);
      return { venues, columns };
    });
    this.worker.post(
      {
        type: 'bars',
        revision,
        bars,
        ...(context ? { context } : {}),
        ...(flows.length ? { flows } : {}),
      },
      transfer,
    );
  }

  // ------------------------------------------------------------ timeframes

  private sendTimeframeMap(force: boolean): void {
    const map = timeframeMap(this.list, this.chart.getInterval());
    const key = JSON.stringify(map);
    if (!force && key === this.tfMapKey) return;
    this.tfMapKey = key;
    this.tfMap = map;
    this.worker.post({ type: 'timeframeMap', map });
    this.sendContext();
  }

  /** Exchange timezone/session (calendar periods, e.g. VWAP anchors) and intervals, when changed. */
  private sendContext(): void {
    if (this.deferContext) return;
    const context = this.takeContext();
    if (context) this.worker.post({ type: 'context', context });
  }

  /** The context if it changed since last sent (and mark it sent), else null. */
  private takeContext(): RuntimeContext | null {
    const info = this.chart.symbolInfo;
    const timeframeSeconds: Record<string, number> = {};
    for (const tf of Object.values(this.tfMap)) if (tf) timeframeSeconds[tf] = secondsOf(tf);
    const context: RuntimeContext = {
      timezone: info?.timezone ?? 'UTC',
      session: info?.session ?? null,
      intervalSeconds: secondsOf(this.chart.getInterval()),
      timeframeSeconds,
      events: this.events,
      fundamentals: this.fundamentals,
      options: this.options,
    };
    const key = JSON.stringify(context);
    if (key === this.contextKey) return null;
    this.contextKey = key;
    return context;
  }

  // ------------------------------------------------------------ order flow

  /**
   * Start and stop the history loaders the shown instances need: one per set of
   * exchanges, and one for the footprint's price levels.
   */
  private ensureFlow(): void {
    if (this.destroyed || this.deferContext) return;
    const needed = new Set<OrderFlowVenues>();
    let rowSize: number | null = null;
    for (const inst of this.list) {
      if (!this.effectiveVisible(inst)) continue;
      const def = getIndicator(inst.type);
      if (!def) continue;
      const inputs = coerceInputs(def, inst.inputs);
      if (usesOrderFlow(def, inputs)) needed.add(orderFlowVenues(def, inputs));
      else if (this.isFootprint(def)) rowSize ??= Number(inputs.rowSize) || 0;
    }
    const symbol = this.chart.getSymbol();
    const interval = this.chart.getInterval();
    const key = `${symbol}|${interval}`;
    if (key !== this.flowKey) this.dropFlows();
    this.flowKey = key;
    this.flowBlocked =
      needed.size || rowSize !== null
        ? flowUnavailable(
            symbol,
            this.opts.replay?.() ?? false,
            BRICK_TYPES.has(this.opts.chartType?.() ?? 'candles'),
          )
        : null;
    const deps = this.opts.orderFlow;
    const span = secondsOf(interval);
    const usable = deps && !this.flowBlocked && span > 0 ? deps : null;
    const chart = this.chart;
    const times = {
      get length() {
        return chart.store.length;
      },
      get time() {
        return chart.store.time;
      },
    };
    const feed = { symbol, interval, span, times, onStatus: () => this.onFlowStatus() };

    for (const [venues, loader] of this.flows) {
      if (usable && needed.has(venues)) continue;
      loader.destroy();
      this.flows.delete(venues);
    }
    const wanted = new Map<OrderFlowVenues, FlowBarsLoader | null>();
    for (const venues of needed) {
      let loader = this.flows.get(venues) ?? null;
      if (!loader && usable) {
        loader = new FlowBarsLoader({
          ...feed,
          deps: usable,
          venues,
          onData: (from) => this.postFlow(venues, Math.max(0, barAt(times, from))),
        });
        this.flows.set(venues, loader);
      }
      wanted.set(venues, loader);
    }
    const changed = [...wanted.keys()].filter(
      (v) => !this.flowNeeds.has(v) || this.flowNeeds.get(v) !== wanted.get(v),
    );
    this.flowNeeds = wanted;
    for (const venues of changed) this.postFlow(venues, 0);

    if (usable && rowSize !== null) {
      if (this.footprint) this.footprint.setRowSize(rowSize);
      else
        this.footprint = new FootprintFeed({
          ...feed,
          deps: usable,
          rowSize,
          visible: () => this.chart.getVisibleTimeRange?.() ?? null,
          onData: (data) => this.chart.setFootprint?.(data),
        });
    } else this.dropFootprint();
    this.onFlowStatus();
  }

  private isFootprint(def: AnyIndicatorDefinition): boolean {
    return def.outputs.some((o) => o.type === 'footprint');
  }

  private dropFootprint(): void {
    if (!this.footprint) return;
    this.footprint.destroy();
    this.footprint = null;
    this.chart.setFootprint?.(null);
  }

  private dropFlows(): void {
    for (const loader of this.flows.values()) loader.destroy();
    this.flows.clear();
    this.flowNeeds = new Map();
    this.dropFootprint();
  }

  /** The aligned columns of `venues` from bar `from` on (no data: blanks). */
  private postFlow(venues: OrderFlowVenues, from: number): void {
    // A reset is on its way; it sends them with its bars.
    if (this.destroyed || this.sentRevision !== this.chart.seriesRevision) return;
    const length = Math.min(this.sentLength, this.chart.store.length);
    if (from > length || !this.flowNeeds.has(venues)) return;
    const columns = this.flows.get(venues)?.columns(from, length) ?? emptyColumns(length - from);
    const transfer = [columns.buy.buffer, columns.sell.buffer, columns.coverage.buffer];
    const revision = this.sentRevision;
    this.worker.post(
      from === 0
        ? { type: 'flow', revision, venues, columns }
        : { type: 'flowUpdate', revision, venues, from, columns },
      transfer,
    );
  }

  /** Waiting or error status of an instance built on order flow, else null. */
  private flowError(inst: IndicatorState): InstanceStatus | null {
    const status = this.flowStatus(inst);
    return status && status.state !== 'ok' ? status : null;
  }

  private flowStatus(inst: IndicatorState): InstanceStatus | null {
    const def = getIndicator(inst.type);
    if (!def) return null;
    const inputs = coerceInputs(def, inst.inputs);
    const flow = usesOrderFlow(def, inputs);
    if (!flow && !this.isFootprint(def)) return null;
    if (this.flowBlocked) return { state: 'error', message: this.flowBlocked };
    const feed = flow ? this.flows.get(orderFlowVenues(def, inputs)) : this.footprint;
    if (!feed) return null;
    if (feed.problem) return { state: 'error', message: feed.problem };
    return feed.loading ? { state: 'waiting', data: 'orderFlow' } : { state: 'ok' };
  }

  /** A loader started, answered or failed: show it on the instances. */
  private onFlowStatus(): void {
    if (this.destroyed) return;
    // A problem blanks the values; recovering brings them back.
    for (const venues of this.flowNeeds.keys()) this.postFlow(venues, 0);
    if (this.footprint?.problem) this.chart.setFootprint?.(null);
    for (const inst of this.list) {
      if (!this.applied.has(inst.id) || !this.effectiveVisible(inst)) continue;
      const status = this.flowStatus(inst);
      if (!status) continue;
      const prev = this.opts.runtime.getState().status[inst.id];
      if (JSON.stringify(prev) !== JSON.stringify(status)) this.setStatus(inst.id, status);
    }
    this.updateFlowNotes();
  }

  /** Say where the footprint's price levels begin, when the view reaches further back. */
  private updateFlowNotes(): void {
    const feed = this.footprint;
    const notes: Record<string, string> = {};
    const from = this.chart.getVisibleTimeRange?.()?.from;
    let note = '';
    if (feed?.pending && !feed.problem) note = LOADING_HISTORY;
    else if (feed && !feed.problem && !feed.loading) {
      if (feed.levelsFrom === null) note = 'No price levels yet, they are saved from now on';
      else if (feed.levelsFrom !== undefined && from !== undefined && from < feed.levelsFrom)
        note = `Price levels from ${levelsDate(feed.levelsFrom, this.chart.symbolInfo?.timezone ?? undefined)}`;
    }
    if (note)
      for (const inst of this.list) {
        const def = getIndicator(inst.type);
        if (def && this.isFootprint(def)) notes[inst.id] = note;
      }
    for (const inst of this.list) {
      const def = getIndicator(inst.type);
      if (!def) continue;
      const inputs = coerceInputs(def, inst.inputs);
      if (!usesOrderFlow(def, inputs)) continue;
      const loader = this.flows.get(orderFlowVenues(def, inputs));
      if (loader?.pending && !loader.problem) notes[inst.id] = LOADING_HISTORY;
    }
    const prev = this.opts.runtime.getState().notes ?? {};
    if (JSON.stringify(prev) !== JSON.stringify(notes)) this.opts.runtime.setState({ notes });
  }

  // ---------------------------------------------------------------- events

  /** Some instance resets at events (e.g. VWAP anchored to earnings). */
  private needsEvents(): boolean {
    return this.list.some((inst) => {
      const def = getIndicator(inst.type);
      return def !== undefined && usesEvents(def, coerceInputs(def, inst.inputs));
    });
  }

  /** Load the chart symbol's events once an instance needs them; they reach the worker with the context. */
  private ensureEvents(): void {
    const load = this.opts.loadEvents;
    if (!load || !this.needsEvents()) return;
    const symbol = this.chart.getSymbol();
    if (symbol === this.eventsSymbol) return;
    this.dropEvents();
    this.eventsSymbol = symbol;
    // No events exist for an expression or spread.
    if (isExpressionSymbol(symbol)) return;
    const mine = this.eventsToken;
    load(symbol).then(
      (res) => {
        if (mine !== this.eventsToken || this.destroyed) return;
        this.events = eventTimesOf(res);
        this.sendContext();
      },
      () => {
        // Unknown symbol or provider down: event anchors accumulate over the whole
        // series (the chart's event markers and the Details panel show the error).
        // Forget the symbol so the next chart reset or indicator change retries; there
        // is no timer, so a down provider cannot cause a retry loop.
        if (mine === this.eventsToken && this.eventsSymbol === symbol) this.eventsSymbol = null;
      },
    );
  }

  private dropEvents(): void {
    this.eventsToken++;
    this.eventsSymbol = null;
    this.events = null;
  }

  /** Some instance reads the symbol's financial statements. */
  private needsFundamentals(): boolean {
    return this.list.some((inst) => {
      const def = getIndicator(inst.type);
      return def !== undefined && usesFundamentals(def, coerceInputs(def, inst.inputs));
    });
  }

  /** Load the chart symbol's statements once an instance needs them; they reach the worker with the context. */
  private ensureFundamentals(): void {
    const load = this.opts.loadFundamentals;
    if (!load || !this.needsFundamentals()) return;
    const symbol = this.chart.getSymbol();
    if (symbol === this.fundamentalsSymbol) return;
    this.dropFundamentals();
    this.fundamentalsSymbol = symbol;
    // No statements exist for an expression or spread: like any symbol without
    // them, the instances compute once and show their "no data" error.
    if (isExpressionSymbol(symbol)) {
      this.fundamentals = {};
      this.fundamentalsProblem = null;
      this.sendContext();
      return;
    }
    const mine = this.fundamentalsToken;
    load(symbol).then(
      (fund) => {
        if (mine !== this.fundamentalsToken || this.destroyed) return;
        // A symbol without statements (crypto, FX): an empty object (not null)
        // so the instances compute once and show their "no data" error
        // instead of waiting forever.
        this.fundamentals = fund ?? {};
        this.fundamentalsProblem = null;
        this.sendContext();
      },
      (err: unknown) => {
        if (mine !== this.fundamentalsToken || this.destroyed) return;
        // Provider down or unknown symbol: show why on the instances that read
        // statements, and forget the symbol so the next chart reset or
        // indicator change retries (no timer, so no retry loop).
        this.fundamentalsProblem = `Could not load financial statements: ${errText(err)}`;
        if (this.fundamentalsSymbol === symbol) this.fundamentalsSymbol = null;
        this.applyProblems();
      },
    );
  }

  private dropFundamentals(): void {
    this.fundamentalsToken++;
    this.fundamentalsSymbol = null;
    this.fundamentals = null;
    this.fundamentalsProblem = null;
  }

  /**
   * Days of listed expiries the shown instances reading options data need (the largest); 0 when
   * none do. Hidden instances (toggled off, hidden on this interval, indicators hidden) wait.
   */
  private optionsHorizonNeeded(): number {
    let days = 0;
    for (const inst of this.list) {
      if (!this.effectiveVisible(inst)) continue;
      const def = getIndicator(inst.type);
      if (!def) continue;
      const inputs = coerceInputs(def, inst.inputs);
      if (usesOptions(def, inputs)) days = Math.max(days, optionsHorizonDays(def, inputs));
    }
    return days;
  }

  /**
   * Load the chart symbol's options data once an instance needs it (again when the symbol, replay
   * state or the largest horizon grows); it reaches the worker with the context. Where options
   * cannot exist (replay, imported and expression symbols) the instances show why instead of waiting.
   */
  private ensureOptions(): void {
    const load = this.opts.loadOptions;
    const horizon = this.optionsHorizonNeeded();
    if (horizon === 0) {
      if (this.optionsKey !== null || this.optionsProblem !== null) this.dropOptions(true);
      return;
    }
    if (!load) return;
    const symbol = this.chart.getSymbol();
    const unavailable = optionsUnavailableReason(symbol, this.opts.replay?.() ?? false);
    const key = `${symbol}|${unavailable ?? ''}`;
    const same = key === this.optionsKey;
    if (same && (unavailable !== null || horizon <= this.optionsHorizon)) return;
    // A larger horizon of the same symbol keeps the data it has until the new answer arrives.
    if (!same) this.dropOptions();
    this.optionsKey = key;
    this.optionsHorizon = horizon;
    if (unavailable !== null) {
      this.optionsProblem = unavailable;
      this.sendContext();
      this.applyProblems();
      return;
    }
    this.requestOptions(load, symbol, horizon, false);
  }

  private requestOptions(
    load: NonNullable<ControllerOptions['loadOptions']>,
    symbol: string,
    horizon: number,
    retry: boolean,
  ): void {
    const mine = ++this.optionsToken;
    load(symbol, horizon).then(
      ({ data, partial }) => {
        if (mine !== this.optionsToken || this.destroyed) return;
        this.options = data;
        this.optionsProblem = null;
        this.sendContext();
        // Some expiries missing: ask once more soon; otherwise refresh at the usual pace.
        if (partial && !retry) this.armOptionsTimer(load, symbol, OPTIONS_RETRY_MS, true);
        else this.armOptionsTimer(load, symbol, OPTIONS_REFRESH_MS, false);
      },
      (err: unknown) => {
        if (mine !== this.optionsToken || this.destroyed) return;
        if (this.options) {
          // A refresh failed: keep showing what we have and try again later.
          this.armOptionsTimer(load, symbol, OPTIONS_REFRESH_MS, false);
          return;
        }
        // Provider without options, no listed options or down: show why on the instances
        // reading them, and forget the request so the next chart reset or indicator
        // change retries (no timer, so no retry loop).
        this.optionsProblem =
          err instanceof Error &&
          (err.name === 'OptionsUnavailableError' || err.name === 'NoListedOptionsError')
            ? err.message
            : `Could not load options data: ${errText(err)}`;
        this.optionsKey = null;
        this.applyProblems();
      },
    );
  }

  private armOptionsTimer(
    load: NonNullable<ControllerOptions['loadOptions']>,
    symbol: string,
    ms: number,
    retry: boolean,
  ): void {
    this.clearOptionsTimer();
    const mine = this.optionsToken;
    const fire = () => {
      this.optionsTimer = null;
      if (this.destroyed || mine !== this.optionsToken) return;
      // Hidden pages wait for the next round instead of spending requests.
      if (typeof document !== 'undefined' && document.hidden) {
        this.optionsTimer = setTimeout(fire, ms);
        return;
      }
      this.requestOptions(load, symbol, this.optionsHorizon, retry);
    };
    this.optionsTimer = setTimeout(fire, ms);
  }

  private clearOptionsTimer(): void {
    if (this.optionsTimer === null) return;
    clearTimeout(this.optionsTimer);
    this.optionsTimer = null;
  }

  /** Forget the options data and any request or timer; `send` also clears it in the worker. */
  private dropOptions(send = false): void {
    this.optionsToken++;
    this.clearOptionsTimer();
    this.optionsKey = null;
    this.optionsHorizon = 0;
    const had = this.options !== null;
    this.options = null;
    this.optionsProblem = null;
    if (send && had && !this.destroyed) this.sendContext();
  }

  private dropTimeframes(): void {
    for (const s of this.tfSeries.values()) s.unsub?.();
    this.tfSeries.clear();
  }

  private onTimeframes(tfs: string[]): void {
    this.required = tfs;
    for (const [tf, s] of this.tfSeries) {
      if (tfs.includes(tf)) continue;
      s.unsub?.();
      this.tfSeries.delete(tf);
    }
    for (const tf of tfs) this.ensureTimeframe(tf);
  }

  /** Fetch (or extend) a timeframe series covering the chart's span plus warm-up. */
  private ensureTimeframe(tf: string, fresh = false): void {
    const store = this.chart.store;
    const n = store.length;
    if (!n) return;
    const chartFirst = store.time[0]!;
    const cur = this.tfSeries.get(tf);
    if (cur) {
      // The chart's series reset (e.g. older history loaded): page older bars again.
      cur.pages = 0;
      this.extendTimeframe(tf, cur);
      return;
    }
    let interval;
    try {
      interval = parseInterval(tf);
    } catch (err) {
      this.onError(errText(err));
      return;
    }
    const entry: TfSeries = {
      loaded: false,
      first: Infinity,
      complete: false,
      bars: null,
      busy: false,
      resyncing: false,
      resyncAgain: false,
      pages: 0,
      unsub: null,
    };
    this.tfSeries.set(tf, entry);
    const end = Math.max(store.time[n - 1]!, Date.now() / 1000);
    const limit = Math.min(
      TF_MAX_BARS,
      Math.ceil((end - chartFirst) / intervalSeconds(interval)) + TF_WARMUP,
    );
    const symbol = this.chart.getSymbol();
    const prepost = this.opts.prepost?.() ?? false;
    const current = () => !this.destroyed && this.tfSeries.get(tf) === entry;
    this.feed
      .getBars({ symbol, interval, limit, prepost, ...(fresh && { fresh }) })
      .then((res) => {
        if (!current()) return;
        const len = res.bars.time.length;
        if (!len) {
          // Nothing yet (e.g. a new listing): the instance keeps waiting; retry on the next reset.
          this.tfSeries.delete(tf);
          return;
        }
        entry.loaded = true;
        entry.first = res.bars.time[0]!;
        entry.complete = !res.hasMore;
        // Copies: the feed may cache the arrays it returned.
        const bars = copyColumns(res.bars, len);
        entry.bars = bars;
        this.sendTimeframeBars(tf, bars);
        const info = this.chart.symbolInfo;
        this.subscribeTimeframe(tf, entry, {
          symbol,
          interval,
          prepost,
          timezone: info?.timezone ?? null,
          session: info?.session ?? null,
        });
        this.extendTimeframe(tf, entry);
      })
      .catch((err: unknown) => {
        if (!current()) return;
        // Retry on the next reset.
        this.tfSeries.delete(tf);
        this.onError(`Could not load ${tf} bars: ${errText(err)}`);
      });
  }

  /** Subscribe to live bars of a loaded timeframe series from its last bar (replacing any earlier subscription). */
  private subscribeTimeframe(tf: string, entry: TfSeries, req: SubscribeRequest): void {
    const cols = entry.bars;
    if (!cols) return;
    const n = cols.time.length;
    const last: Bar | null = n
      ? {
          time: cols.time[n - 1]!,
          open: cols.open[n - 1]!,
          high: cols.high[n - 1]!,
          low: cols.low[n - 1]!,
          close: cols.close[n - 1]!,
          volume: cols.volume[n - 1]!,
        }
      : null;
    const current = () => !this.destroyed && this.tfSeries.get(tf) === entry;
    const old = entry.unsub;
    entry.unsub = this.feed.subscribe(
      req,
      last,
      (bar) => {
        if (!current()) return;
        if (entry.bars) entry.bars = upsertBar(entry.bars, bar);
        this.worker.post({ type: 'tfBar', tf, bar });
      },
      () => this.resyncTimeframe(tf, entry, req),
    );
    old?.();
  }

  /** The live connection of a timeframe series came back after an outage: backfill the missed bars. */
  private resyncTimeframe(tf: string, entry: TfSeries, req: SubscribeRequest): void {
    if (this.destroyed || this.tfSeries.get(tf) !== entry || !entry.loaded) return;
    if (entry.resyncing) {
      entry.resyncAgain = true;
      return;
    }
    entry.resyncing = true;
    void this.doResyncTimeframe(tf, entry, req).finally(() => {
      entry.resyncing = false;
      if (entry.resyncAgain) {
        entry.resyncAgain = false;
        this.resyncTimeframe(tf, entry, req);
      }
    });
  }

  /**
   * Re-fetch the bars since the last known one (bypassing feed caches), merge them
   * over the tail, resend the series and re-subscribe from the corrected last bar.
   * A result that leaves a real gap after the loaded bars reloads the series; one
   * starting before them replaces the whole series.
   */
  private async doResyncTimeframe(
    tf: string,
    entry: TfSeries,
    req: SubscribeRequest,
  ): Promise<void> {
    const current = () => !this.destroyed && this.tfSeries.get(tf) === entry;
    const lastTime = entry.bars?.time[entry.bars.time.length - 1];
    const elapsed =
      lastTime === undefined
        ? 0
        : Math.ceil((Date.now() / 1000 - lastTime) / intervalSeconds(req.interval));
    let fetched = false;
    try {
      const res = await this.feed.getBars({
        symbol: req.symbol,
        interval: req.interval,
        limit: Math.min(TF_MAX_BARS, Math.max(0, elapsed) + 3),
        prepost: req.prepost ?? false,
        fresh: true,
      });
      fetched = true;
      if (!current() || !entry.bars) return;
      const len = res.bars.time.length;
      if (len) {
        const startsEarlier = !entry.bars.time.length || res.bars.time[0]! < entry.bars.time[0]!;
        const merged = replaceTailColumns(entry.bars, res.bars, len);
        if (!merged) {
          // A real gap after what is loaded: refetch the series from scratch.
          entry.unsub?.();
          entry.unsub = null;
          this.tfSeries.delete(tf);
          this.ensureTimeframe(tf, true);
          return;
        }
        entry.bars = merged;
        entry.first = merged.time[0]!;
        if (startsEarlier) entry.complete = !res.hasMore;
        this.sendTimeframeBars(tf, merged);
      }
      this.subscribeTimeframe(tf, entry, req);
    } catch (err) {
      // Offline again or a bad response: keep what we have; the next reconnect retries.
      // Anything thrown after the fetch is a bug: do not swallow it silently.
      if (fetched) console.warn('timeframe resync failed', err);
    }
  }

  /** A copy of the series to the worker (the posted arrays are transferred). */
  private sendTimeframeBars(tf: string, src: BarColumns): void {
    const bars = copyColumns(src, src.time.length);
    this.worker.post({ type: 'tfBars', tf, bars }, buffers(bars));
  }

  /**
   * Page older bars of a loaded timeframe series with `getBars({ to })` while
   * the chart starts before it, then resend the whole series. Stops when the
   * provider has no more (or returns nothing older) and after `TF_MAX_PAGES`.
   */
  private extendTimeframe(tf: string, entry: TfSeries): void {
    if (this.destroyed || !entry.loaded || entry.complete || entry.busy || !entry.bars) return;
    if (entry.pages >= TF_MAX_PAGES) return;
    const store = this.chart.store;
    if (!store.length) return;
    const chartFirst = store.time[0]!;
    if (entry.first <= chartFirst) return;
    let interval;
    try {
      interval = parseInterval(tf);
    } catch {
      // Unreachable: the series was loaded with this interval.
      return;
    }
    entry.busy = true;
    entry.pages++;
    const to = entry.first;
    const limit = Math.min(
      TF_MAX_BARS,
      Math.ceil((to - chartFirst) / intervalSeconds(interval)) + TF_WARMUP,
    );
    const prepost = this.opts.prepost?.() ?? false;
    const current = () => !this.destroyed && this.tfSeries.get(tf) === entry;
    this.feed
      .getBars({ symbol: this.chart.getSymbol(), interval, to, limit, prepost })
      .then((res) => {
        entry.busy = false;
        if (!current() || !entry.bars) return;
        let len = res.bars.time.length;
        // Only bars strictly older than the series (a provider may include `to`).
        while (len > 0 && res.bars.time[len - 1]! >= to) len--;
        // Nothing older came back: stop, even if the provider claims more.
        entry.complete = !res.hasMore || len === 0;
        if (!len) return;
        entry.bars = concatColumns(res.bars, len, entry.bars);
        entry.first = entry.bars.time[0]!;
        this.sendTimeframeBars(tf, entry.bars);
        this.extendTimeframe(tf, entry);
      })
      .catch((err: unknown) => {
        entry.busy = false;
        if (!current()) return;
        // Keep what is loaded; older bars are retried after the next reset.
        entry.pages = TF_MAX_PAGES;
        this.onError(`Could not load older ${tf} bars: ${errText(err)}`);
      });
  }

  // ------------------------------------------------------ external symbols

  private onSymbolProblem(symbol: string, message: string | null): void {
    if (message === null) this.symbolProblems.delete(symbol);
    else {
      this.symbolProblems.set(symbol, message);
      this.onError(`Could not load ${symbol}: ${message}`);
    }
    this.applyProblems();
  }

  /** Error status of an instance that reads a symbol which cannot be shown, else null. */
  private externalError(inst: IndicatorState): InstanceStatus | null {
    const def = getIndicator(inst.type);
    if (!def) return null;
    for (const symbol of externalSymbols(def, inst.inputs)) {
      const message =
        this.external.unavailableReason === BRICK_MESSAGE
          ? BRICK_MESSAGE
          : (this.symbolProblems.get(symbol) ?? this.external.unavailableReason);
      if (message) return { state: 'error', message: `${symbol}: ${message}` };
    }
    return null;
  }

  /** Show load failures / unavailability on the instances that read those symbols. */
  private applyProblems(): void {
    if (this.destroyed) return;
    const status: Record<string, InstanceStatus> = {};
    for (const inst of this.list) {
      const err =
        this.fundamentalsError(inst) ??
        this.optionsError(inst) ??
        this.externalError(inst) ??
        this.flowError(inst);
      if (err) status[inst.id] = err;
    }
    if (Object.keys(status).length)
      this.opts.runtime.setState((s) => ({ status: { ...s.status, ...status } }));
  }

  /** Error status of an instance whose statements failed to load, else null. */
  private fundamentalsError(inst: IndicatorState): InstanceStatus | null {
    if (!this.fundamentalsProblem) return null;
    const def = getIndicator(inst.type);
    return def && usesFundamentals(def, coerceInputs(def, inst.inputs))
      ? { state: 'error', message: this.fundamentalsProblem }
      : null;
  }

  /** Error status of an instance whose options data is missing for a known reason, else null. */
  private optionsError(inst: IndicatorState): InstanceStatus | null {
    if (!this.optionsProblem) return null;
    const def = getIndicator(inst.type);
    return def && usesOptions(def, coerceInputs(def, inst.inputs))
      ? { state: 'error', message: this.optionsProblem }
      : null;
  }

  // --------------------------------------------------------------- results

  private onMessage(msg: FromWorker): void {
    if (this.destroyed) return;
    switch (msg.type) {
      case 'symbols':
        this.external.setRequired(msg.symbols);
        return;
      case 'results':
        this.onResults(msg);
        return;
      case 'timeframes':
        this.onTimeframes(msg.timeframes);
        return;
      case 'resync':
        this.onResync(msg);
        return;
      case 'error': {
        if (msg.id === undefined) {
          this.fail(msg.message);
          return;
        }
        const inst = this.lookup(msg.id);
        const name = inst ? (getIndicator(inst.type)?.shortName ?? inst.type) : msg.id;
        this.setStatus(msg.id, { state: 'error', message: msg.message });
        this.onError(`${name}: ${msg.message}`);
        return;
      }
    }
  }

  /** A live bar did not fit the worker's series: resend everything, once per burst. */
  private onResync(msg: Extract<FromWorker, { type: 'resync' }>): void {
    if (this.failed) return;
    // A newer full series is already on its way, or the chart moved on (its reset resends).
    if (msg.bars < this.barsSent || msg.revision !== this.sentRevision) return;
    if (msg.revision !== this.chart.seriesRevision || !this.chart.store.length) return;
    if (++this.resyncs > MAX_RESYNCS) {
      this.fail('Indicator data keeps falling out of sync with the chart');
      return;
    }
    this.sendBars(msg.revision);
  }

  /** Report a fatal worker failure once; stop resending to it. */
  private fail(message: string): void {
    if (this.failed) return;
    this.failed = true;
    this.onError(message);
  }

  private onResults(msg: Extract<FromWorker, { type: 'results' }>): void {
    if (msg.ms !== undefined) this.opts.onComputeTime?.(msg.ms);
    // A live bar applied cleanly: the worker is in step again. Only the
    // indicator worker's own (non-script) results count: sandboxes have their
    // own resync budget in the router, and must not reset this one.
    const builtin = msg.changes.filter((c) => {
      const inst = this.lookup(c.id);
      return inst !== undefined && !isUserScriptType(inst.type);
    });
    if (
      msg.revision === this.sentRevision &&
      builtin.length > 0 &&
      builtin.every((c) => c.from > 0)
    )
      this.resyncs = 0;
    if (msg.revision !== this.chart.seriesRevision) return;
    const status: Record<string, InstanceStatus> = {};
    for (const ch of msg.changes) {
      if (!this.applied.has(ch.id)) continue;
      const inst = this.lookup(ch.id);
      status[ch.id] =
        (inst &&
          (this.fundamentalsError(inst) ??
            this.optionsError(inst) ??
            this.externalError(inst) ??
            this.flowError(inst))) ||
        ch.status;
      const { revision, length } = msg;
      this.engine(() => {
        if (ch.from === 0)
          this.chart.setStudyData(ch.id, {
            revision,
            length,
            values: ch.values,
            colors: ch.colors,
            ...(ch.cones ? { cones: ch.cones } : {}),
          });
        else
          this.chart.updateStudyData(ch.id, {
            revision,
            from: ch.from,
            length,
            values: ch.values,
            colors: ch.colors,
            ...(ch.cones ? { cones: ch.cones } : {}),
          });
      });
    }
    this.opts.runtime.setState((s) => ({
      status: { ...s.status, ...status },
      tick: s.tick + 1,
    }));
  }
}
