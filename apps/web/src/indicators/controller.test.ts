import {
  SeriesStore,
  type Bar,
  type BarColumns,
  type ChartEvents,
  type ChartType,
  type DataFeed,
  type FootprintData,
  type GetBarsRequest,
  type StudyData,
  type StudyDataPatch,
  type StudyInfo,
  type StudySpec,
  type StudyTarget,
  type SubscribeRequest,
  type SymbolInfo,
} from '@tickerglass/engine';
import {
  IndicatorRuntime,
  defaultRegistry,
  defineIndicator,
  getIndicator,
  registerIndicator,
  type BarsEvents,
  type FundamentalsData,
  type InputValueMap,
} from '@tickerglass/indicators';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useHistory } from '../commands/history';
import { addIndicator, removeIndicators } from './actions';
import {
  IndicatorController,
  OPTIONS_REFRESH_MS,
  OPTIONS_RETRY_MS,
  type ChartHost,
  type ControllerOptions,
  type WorkerPort,
  replaceTailColumns,
  upsertBar,
} from './controller';
import { createInstance, type IndicatorState } from './model';
import type { FromWorker, ToWorker } from './protocol';
import { useIndicatorRuntime, useIndicatorStore } from './store';
import { WorkerCore } from './workerCore';
import { MAX_SCRIPT_INSTANCES_PER_CHART, SCRIPT_INSTANCE_CAP_MESSAGE } from './sandbox/limits';
import { useScriptsStore } from '../scripts/store';
import type { FlowDeps } from '../orderflow/flowBars';
import { fakeFlow, flowBars } from '../orderflow/test-stream';
import type { EventsResponse } from '../events/api';
import { NoListedOptionsError, OptionsUnavailableError, type LoadedOptionsTerm } from './options';

// A whole-indicator timeframe test definition (Pivot Points style).
if (!getIndicator('test_tf_close'))
  registerIndicator(
    defineIndicator({
      id: 'test_tf_close',
      name: 'Timeframe close',
      shortName: 'TFC',
      category: 'other',
      overlay: true,
      inputs: { timeframe: { kind: 'timeframe', label: 'Timeframe', default: 'auto' } },
      outputs: [{ type: 'plot', id: 'v', title: 'Close', kind: 'line', color: '#fff' }],
      setup: () => (c) => c.set('v', c.close[c.i]!),
    }),
  );

const DAY = 86_400;
const START = 1_700_006_400; // a Monday 00:00 UTC

function makeBars(n: number, step = DAY, start = START, seed = 1): BarColumns {
  const cols: BarColumns = {
    time: new Float64Array(n),
    open: new Float64Array(n),
    high: new Float64Array(n),
    low: new Float64Array(n),
    close: new Float64Array(n),
    volume: new Float64Array(n),
  };
  let p = 100;
  for (let i = 0; i < n; i++) {
    const c = p + Math.sin(i * 0.7 + seed) * 2;
    cols.time[i] = start + i * step;
    cols.open[i] = p;
    cols.close[i] = c;
    cols.high[i] = Math.max(p, c) + 1;
    cols.low[i] = Math.min(p, c) - 1;
    cols.volume[i] = 1000 + i;
    p = c;
  }
  return cols;
}

interface FakeStudy {
  spec: StudySpec;
  paneId: string;
  visible: boolean;
  revision: number;
  length: number;
  values: Record<string, number[]>;
  cones: StudyData['cones'];
  sets: number;
  patches: StudyDataPatch[];
}

class FakeChart implements ChartHost {
  readonly store = new SeriesStore();
  symbolInfo: SymbolInfo | null = null;
  seriesRevision = 0;
  symbol = 'AAPL';
  interval = '1D';
  studies = new Map<string, FakeStudy>();
  private listeners = new Map<string, Set<(p: unknown) => void>>();

  getSymbol() {
    return this.symbol;
  }
  getInterval() {
    return this.interval;
  }
  on<K extends keyof ChartEvents>(event: K, fn: (p: ChartEvents[K]) => void): () => void {
    const set = this.listeners.get(event) ?? new Set();
    this.listeners.set(event, set);
    set.add(fn as (p: unknown) => void);
    return () => set.delete(fn as (p: unknown) => void);
  }
  emit<K extends keyof ChartEvents>(event: K, p: ChartEvents[K]): void {
    for (const fn of this.listeners.get(event) ?? []) fn(p);
  }

  load(cols: BarColumns): void {
    this.store.setAll(cols);
    this.seriesRevision++;
    this.emit('seriesChange', {
      kind: 'reset',
      revision: this.seriesRevision,
      length: this.store.length,
    });
  }
  tick(bar: Bar): void {
    const r = this.store.upsert(bar);
    if (r === 'ignored') return;
    this.emit('seriesChange', {
      kind: r,
      revision: this.seriesRevision,
      index: this.store.length - 1,
    });
  }

  /** Pane ids in order; same rules as the engine (newPane reuses an existing id). */
  panes = ['main'];
  private paneOf(target: StudyTarget): string {
    if ('paneId' in target) {
      if (!this.panes.includes(target.paneId)) throw new Error(`Unknown pane: ${target.paneId}`);
      return target.paneId;
    }
    const id = target.newPane.id ?? `new-${this.panes.length}`;
    if (!this.panes.includes(id)) this.panes.push(id);
    return id;
  }
  /** Remove a non-main pane left without studies (engine detachStudy). */
  private dropIfEmpty(paneId: string): void {
    if (paneId === 'main' || [...this.studies.values()].some((s) => s.paneId === paneId)) return;
    this.panes = this.panes.filter((p) => p !== paneId);
    this.emit('paneRemoved', { paneId, studyIds: [] });
  }
  /** Pane menu "Remove pane" (engine removePane). */
  removePane(paneId: string): void {
    const studyIds = [...this.studies.values()].filter((s) => s.paneId === paneId);
    this.panes = this.panes.filter((p) => p !== paneId);
    for (const s of studyIds) this.studies.delete(s.spec.id);
    if (studyIds.length)
      this.emit('paneRemoved', { paneId, studyIds: studyIds.map((s) => s.spec.id) });
  }
  /** Engine setState: all studies dropped, panes kept. */
  clearStudies(): void {
    const ids = [...this.studies.keys()];
    this.studies.clear();
    this.emit('studiesCleared', { ids });
  }
  addStudy(spec: StudySpec): string {
    if (this.studies.has(spec.id)) throw new Error('exists');
    const paneId = this.paneOf(spec.target);
    this.studies.set(spec.id, {
      spec,
      paneId,
      visible: spec.visible,
      revision: -1,
      length: 0,
      values: {},
      cones: undefined,
      sets: 0,
      patches: [],
    });
    return paneId;
  }
  removeStudy(id: string): void {
    const s = this.studies.get(id);
    if (!s) return;
    this.studies.delete(id);
    this.dropIfEmpty(s.paneId);
  }
  moveStudy(id: string, target: StudyTarget): string {
    const s = this.studies.get(id)!;
    const from = s.paneId;
    s.paneId = this.paneOf(target);
    if (s.paneId !== from) this.dropIfEmpty(from);
    return s.paneId;
  }
  getStudies(): StudyInfo[] {
    return [...this.studies.values()].map((s) => ({
      id: s.spec.id,
      paneId: s.paneId,
      title: s.spec.title,
      visible: s.visible,
    }));
  }
  setStudyData(id: string, data: StudyData): void {
    const s = this.studies.get(id)!;
    s.sets++;
    s.revision = data.revision;
    s.length = data.length;
    s.cones = data.cones;
    s.values = Object.fromEntries(
      Object.entries(data.values).map(([k, v]) => [k, Array.from(v.subarray(0, data.length))]),
    );
  }
  updateStudyData(id: string, patch: StudyDataPatch): void {
    const s = this.studies.get(id)!;
    if (patch.revision !== s.revision || patch.from > s.length) return;
    s.patches.push(patch);
    s.length = patch.length;
    if (patch.cones) s.cones = patch.cones;
    for (const [k, v] of Object.entries(patch.values)) {
      const arr = (s.values[k] ??= []);
      arr.length = patch.from;
      arr.push(...v);
    }
  }
  setStudyVisible(id: string, visible: boolean): void {
    this.studies.get(id)!.visible = visible;
  }
  updateStudySpec(id: string, patch: Partial<Omit<StudySpec, 'id' | 'target'>>): void {
    const s = this.studies.get(id)!;
    s.spec = { ...s.spec, ...patch };
  }
  setStudyStyle(): void {}
  getStudyValues() {
    return [];
  }
  getLegendSlot() {
    return null;
  }
  footprint: FootprintData | null = null;
  setFootprint(data: FootprintData | null): void {
    this.footprint = data;
  }
  getVisibleTimeRange() {
    const n = this.store.length;
    return n ? { from: this.store.time[0]!, to: this.store.time[n - 1]! } : null;
  }
}

/** Worker running in-process; messages are delivered asynchronously like postMessage. */
function inProcessWorker(log: ToWorker[]): WorkerPort {
  let listener: ((m: FromWorker) => void) | null = null;
  const core = new WorkerCore((msg) => queueMicrotask(() => listener?.(msg)));
  return {
    post: (msg) => {
      log.push(msg);
      queueMicrotask(() => core.handle(msg));
    },
    listen: (fn) => {
      listener = fn;
    },
    terminate: () => {
      listener = null;
    },
  };
}

const settle = () => new Promise((r) => setTimeout(r, 0));

function stubFeed(
  bars: (req: GetBarsRequest) => BarColumns,
): DataFeed & { requests: GetBarsRequest[] } {
  const requests: GetBarsRequest[] = [];
  return {
    requests,
    resolveSymbol: () => Promise.reject(new Error('unused')),
    searchSymbols: () => Promise.resolve([]),
    getBars: async (req) => {
      requests.push(req);
      return { bars: bars(req), hasMore: false };
    },
    subscribe: () => () => {},
  };
}

function inst(type: string, inputs: InputValueMap = {}, patch: Partial<IndicatorState> = {}) {
  return { ...createInstance(getIndicator(type)!, undefined, inputs), ...patch };
}

/** Reference values straight from the runtime. */
function reference(type: string, inputs: InputValueMap, bars: BarColumns, outputId: string) {
  const rt = new IndicatorRuntime();
  rt.add({ id: 'x', type, inputs });
  rt.setBars(bars);
  const r = rt.result('x')!;
  return Array.from(r.values[outputId]!.subarray(0, r.length));
}

/** Port whose replies the test sends by hand. */
function manualWorker(log: ToWorker[]): WorkerPort & { reply: (m: FromWorker) => void } {
  let listener: ((m: FromWorker) => void) | null = null;
  return {
    post: (msg) => log.push(msg),
    listen: (fn) => {
      listener = fn;
    },
    terminate: () => {
      listener = null;
    },
    reply: (m) => listener?.(m),
  };
}

function setup(
  opts: {
    feed?: DataFeed;
    worker?: (log: ToWorker[]) => WorkerPort;
    lost?: boolean;
    chartType?: () => ChartType;
    dataEpoch?: () => number;
    prepost?: () => boolean;
    loadEvents?: ControllerOptions['loadEvents'];
    loadFundamentals?: ControllerOptions['loadFundamentals'];
    loadOptions?: ControllerOptions['loadOptions'];
    replay?: () => boolean;
    orderFlow?: FlowDeps;
  } = {},
) {
  const chart = new FakeChart();
  const log: ToWorker[] = [];
  const frames: (() => void)[] = [];
  const onError = vi.fn();
  const ctl = new IndicatorController({
    chart,
    runtime: useIndicatorRuntime,
    feed: opts.feed ?? stubFeed(() => makeBars(0)),
    worker: (opts.worker ?? inProcessWorker)(log),
    schedule: (fn) => frames.push(fn),
    onError,
    // As the app: lost studies are removed from the store (an undoable removal).
    ...(opts.lost ? { onStudiesLost: removeIndicators } : {}),
    ...(opts.chartType ? { chartType: opts.chartType } : {}),
    ...(opts.dataEpoch ? { dataEpoch: opts.dataEpoch } : {}),
    ...(opts.prepost ? { prepost: opts.prepost } : {}),
    ...(opts.loadEvents ? { loadEvents: opts.loadEvents } : {}),
    ...(opts.loadFundamentals ? { loadFundamentals: opts.loadFundamentals } : {}),
    ...(opts.loadOptions ? { loadOptions: opts.loadOptions } : {}),
    ...(opts.replay ? { replay: opts.replay } : {}),
    ...(opts.orderFlow ? { orderFlow: opts.orderFlow } : {}),
  });
  const frame = () => frames.splice(0).forEach((f) => f());
  return { chart, log, ctl, frame, onError };
}

beforeEach(() => {
  useIndicatorRuntime.setState({ status: {}, panes: {}, notes: {}, tick: 0 });
  useIndicatorStore.setState({ instances: [] });
  useHistory.getState().clear();
});

describe('IndicatorController', () => {
  it('computes on load and coalesces live ticks per frame', async () => {
    const { chart, log, ctl, frame } = setup();
    const sma = inst('sma', { length: 5 });
    ctl.sync([sma]);
    const bars = makeBars(60);
    chart.load(bars);
    await settle();
    const s = chart.studies.get(sma.id)!;
    expect(s.paneId).toBe('main');
    expect(s.spec.title).toBe('SMA 5 close');
    expect(s.revision).toBe(1);
    expect(s.values.ma).toEqual(reference('sma', { length: 5 }, bars, 'ma'));
    expect(useIndicatorRuntime.getState().status[sma.id]).toEqual({ state: 'ok' });

    // Two ticks on the last bar and one append in the same frame: two bar messages.
    const last = chart.store.bar(59)!;
    chart.tick({ ...last, close: last.close + 1 });
    chart.tick({ ...last, close: last.close + 2 });
    chart.tick({ ...last, time: last.time + DAY, open: 1, high: 2, low: 0.5, close: 1.5 });
    const before = log.length;
    frame();
    const sent = log.slice(before);
    expect(sent.map((m) => (m.type === 'bar' ? m.index : -1))).toEqual([59, 60]);
    await settle();
    expect(s.sets).toBe(1);
    expect(s.length).toBe(61);
    const st = chart.store;
    const all = {
      time: st.time.slice(0, 61),
      open: st.open.slice(0, 61),
      high: st.high.slice(0, 61),
      low: st.low.slice(0, 61),
      close: st.close.slice(0, 61),
      volume: st.volume.slice(0, 61),
    };
    expect(s.values.ma).toEqual(reference('sma', { length: 5 }, all, 'ma'));
  });

  it('drops results of a superseded series revision', async () => {
    const { chart, ctl } = setup();
    const sma = inst('sma', { length: 3 });
    ctl.sync([sma]);
    chart.load(makeBars(30));
    const second = makeBars(40, DAY, START, 7);
    chart.load(second);
    await settle();
    const s = chart.studies.get(sma.id)!;
    expect(s.sets).toBe(1);
    expect(s.revision).toBe(2);
    expect(s.values.ma).toEqual(reference('sma', { length: 3 }, second, 'ma'));
  });

  it('mirrors input, visibility, placement changes and removal', async () => {
    const { chart, log, ctl } = setup();
    const a = inst('sma', { length: 5 });
    ctl.sync([a]);
    chart.load(makeBars(30));
    await settle();
    ctl.sync([{ ...a, inputs: { ...a.inputs, length: 8 } }]);
    expect(log.at(-1)).toMatchObject({ type: 'setInputs', id: a.id });
    expect(chart.studies.get(a.id)!.spec.title).toBe('SMA 8 close');

    // Days only: hidden after switching to an hourly chart.
    const vis = { ...a, inputs: { ...a.inputs, length: 8 }, visibility: daysOnly() };
    ctl.sync([vis]);
    expect(chart.studies.get(a.id)!.visible).toBe(true);
    chart.interval = '1h';
    chart.load(makeBars(30, 3600));
    expect(chart.studies.get(a.id)!.visible).toBe(false);

    ctl.sync([{ ...vis, placement: 'own' }]);
    expect(chart.studies.get(a.id)!.paneId).toBe(`pane-${a.id}`);
    expect(useIndicatorRuntime.getState().panes[a.id]).toBe(`pane-${a.id}`);

    ctl.setHidden(true);
    ctl.sync([]);
    expect(chart.studies.has(a.id)).toBe(false);
    expect(log.at(-1)).toEqual({ type: 'remove', id: a.id });
  });

  it('draws volume in the price pane on its own scale, on the pane scale elsewhere', async () => {
    const { chart, ctl } = setup();
    const vol = inst('volume', {}, { placement: 'main' });
    const ma = inst('sma', { length: 3, source: { instanceId: vol.id, outputId: 'volume' } });
    ctl.sync([vol, ma]);
    chart.load(makeBars(30));
    await settle();
    expect(chart.studies.get(vol.id)!.paneId).toBe('main');
    expect(chart.studies.get(vol.id)!.spec.priceScale).toBe('none');
    // An indicator on Volume in the price pane must not squash the price scale either.
    expect(chart.studies.get(ma.id)!.spec.priceScale).toBe('none');
    ctl.sync([{ ...vol, placement: 'own' }, ma]);
    expect(chart.studies.get(vol.id)!.paneId).toBe(`pane-${vol.id}`);
    expect(chart.studies.get(vol.id)!.spec.priceScale).toBe('pane');
    // The dependent stays where it is (in the price pane), so keeps its own scale.
    expect(chart.studies.get(ma.id)!.paneId).toBe('main');
    expect(chart.studies.get(ma.id)!.spec.priceScale).toBe('none');
    ctl.sync([vol, ma]);
    expect(chart.studies.get(vol.id)!.paneId).toBe('main');
    expect(chart.studies.get(vol.id)!.spec.priceScale).toBe('none');
    // Price-scaled studies stay on the pane scale.
    const sma = inst('sma', { length: 5 });
    ctl.sync([vol, ma, sma]);
    expect(chart.studies.get(sma.id)!.spec.priceScale).toBe('pane');
  });

  it('runs indicator-on-indicator on the source pane', async () => {
    const { chart, ctl } = setup();
    const rsiLike = inst('ema', { length: 4 }, { placement: 'own' });
    const sma = inst('sma', { length: 3, source: { instanceId: rsiLike.id, outputId: 'ema' } });
    ctl.sync([rsiLike, sma]);
    const bars = makeBars(50);
    chart.load(bars);
    await settle();
    expect(chart.studies.get(sma.id)!.paneId).toBe(`pane-${rsiLike.id}`);
    expect(chart.studies.get(sma.id)!.spec.title).toBe('SMA 3 EMA: EMA');
    const ema = reference('ema', { length: 4 }, bars, 'ema');
    const n = ema.length;
    const src = { ...bars, close: Float64Array.from(ema) };
    expect(chart.studies.get(sma.id)!.values.ma).toEqual(
      reference('sma', { length: 3 }, { ...src, time: bars.time.slice(0, n) }, 'ma'),
    );
  });

  it('refetches timeframe bars when the data epoch changes', async () => {
    const feed = stubFeed(() => makeBars(20, 7 * DAY, START - 7 * DAY * 4, 3));
    let epoch = 0;
    const { chart, ctl } = setup({ feed, dataEpoch: () => epoch });
    ctl.sync([inst('test_tf_close')]);
    chart.load(makeBars(40));
    await settle();
    await settle();
    expect(feed.requests).toHaveLength(1);
    chart.load(makeBars(40));
    await settle();
    await settle();
    expect(feed.requests).toHaveLength(1);
    epoch = 1;
    chart.load(makeBars(40));
    await settle();
    await settle();
    expect(feed.requests).toHaveLength(2);
  });

  it('refetches timeframe bars when extended hours are toggled', async () => {
    const feed = stubFeed(() => makeBars(20, 7 * DAY, START - 7 * DAY * 4, 3));
    let prepost = false;
    const { chart, ctl } = setup({ feed, prepost: () => prepost });
    ctl.sync([inst('test_tf_close')]);
    chart.load(makeBars(40));
    await settle();
    await settle();
    chart.load(makeBars(40));
    await settle();
    await settle();
    expect(feed.requests.map((r) => r.prepost)).toEqual([false]);
    prepost = true;
    chart.load(makeBars(40));
    await settle();
    await settle();
    expect(feed.requests.map((r) => r.prepost)).toEqual([false, true]);
  });

  it('fetches higher-timeframe bars for timeframe inputs and aligns them', async () => {
    const weekly = makeBars(20, 7 * DAY, START - 7 * DAY * 4, 3);
    const feed = stubFeed(() => weekly);
    const { chart, log, ctl } = setup({ feed });
    const tf = inst('test_tf_close');
    ctl.sync([tf]);
    expect(log.filter((m) => m.type !== 'context')[0]).toEqual({
      type: 'timeframeMap',
      map: { auto: '1W' },
    });
    expect(log.filter((m) => m.type === 'context').at(-1)).toEqual({
      type: 'context',
      context: {
        timezone: 'UTC',
        session: null,
        intervalSeconds: DAY,
        timeframeSeconds: { '1W': 7 * DAY },
        events: null,
        fundamentals: null,
        options: null,
      },
    });
    const daily = makeBars(40);
    chart.load(daily);
    await settle();
    await settle();
    expect(feed.requests[0]!.interval).toEqual({ unit: 'week', count: 1 });
    const s = chart.studies.get(tf.id)!;
    expect(useIndicatorRuntime.getState().status[tf.id]).toEqual({ state: 'ok' });
    for (const j of [0, 6, 7, 39]) {
      let k = 0;
      while (k + 1 < weekly.time.length && weekly.time[k + 1]! <= daily.time[j]!) k++;
      expect(s.values.v![j]).toBe(weekly.close[k]);
    }
  });

  it('sends the exchange timezone with the bars of a new symbol, once per change', async () => {
    const { chart, log, ctl } = setup();
    ctl.sync([inst('vwap')]);
    chart.symbolInfo = {
      symbol: 'AAPL',
      name: 'Apple',
      exchange: 'NMS',
      exchangeName: 'NasdaqGS',
      type: 'EQUITY',
      currency: 'USD',
      timezone: 'America/New_York',
      session: '0930-1600',
      priceHint: 2,
      minTick: 0.01,
    };
    const before = log.length;
    chart.load(makeBars(10));
    await settle();
    // No standalone context in the reset (it would recompute on the old bars first).
    const reset = log.slice(before);
    expect(reset.filter((m) => m.type === 'context')).toEqual([]);
    const bars = reset.find((m) => m.type === 'bars')!;
    expect(bars).toMatchObject({
      context: { timezone: 'America/New_York', session: '0930-1600' },
    });
    const withContext = () =>
      log.filter((m) => m.type === 'context' || (m.type === 'bars' && m.context));
    const n = withContext().length;
    chart.load(makeBars(12));
    await settle();
    expect(withContext()).toHaveLength(n);
  });

  it('loads events for event-anchored VWAP and sends them when they change', async () => {
    const bars = makeBars(10);
    const t = (i: number) => bars.time[i]!;
    const responses: Record<string, EventsResponse> = {
      AAPL: { dividends: [{ t: t(4) - 60, amount: 0.25 }], splits: [], earnings: [] },
      MSFT: { dividends: [{ t: t(7), amount: 0.8 }] },
    };
    const loadEvents = vi.fn((symbol: string) => Promise.resolve(responses[symbol] ?? {}));
    const { chart, log, ctl } = setup({ loadEvents });
    const session = inst('vwap');
    ctl.sync([session]);
    chart.load(bars);
    await settle();
    // Only event anchors need events.
    expect(loadEvents).not.toHaveBeenCalled();

    const vwap = inst('vwap', { anchor: 'Dividends' });
    ctl.sync([session, vwap]);
    await settle();
    expect(loadEvents.mock.calls).toEqual([['AAPL']]);
    const sent = log.filter((m) => m.type === 'context').at(-1)!;
    expect(sent).toMatchObject({ context: { events: { dividends: [t(4) - 60] } } });
    const want = (events: BarsEvents | null) => {
      const rt = new IndicatorRuntime({ context: { events } });
      rt.add({ id: 'x', type: 'vwap', inputs: { anchor: 'Dividends' } });
      rt.setBars(bars);
      const r = rt.result('x')!;
      return Array.from(r.values.vwap!.subarray(0, r.length));
    };
    const ev = (d: number[]): BarsEvents => ({ dividends: d, splits: [], earnings: [] });
    expect(chart.studies.get(vwap.id)!.values.vwap).toEqual(want(ev([t(4) - 60])));
    expect(want(ev([t(4) - 60]))).not.toEqual(want(null));

    // A new symbol drops the old events and loads its own.
    chart.symbol = 'MSFT';
    chart.load(bars);
    await settle();
    expect(loadEvents.mock.calls).toEqual([['AAPL'], ['MSFT']]);
    expect(chart.studies.get(vwap.id)!.values.vwap).toEqual(want(ev([t(7)])));

    // No events exist for an expression.
    chart.symbol = 'AAPL/MSFT';
    chart.load(bars);
    await settle();
    expect(loadEvents).toHaveBeenCalledTimes(2);
    expect(chart.studies.get(vwap.id)!.values.vwap).toEqual(want(null));
  });

  it('retries a failed events fetch on the next chart reset, not in a loop', async () => {
    const bars = makeBars(30, 3600);
    const loadEvents = vi
      .fn<NonNullable<ControllerOptions['loadEvents']>>()
      .mockRejectedValueOnce(new Error('provider down'))
      .mockResolvedValue({ dividends: [], splits: [], earnings: [] });
    const { chart, ctl } = setup({ loadEvents });
    ctl.sync([inst('vwap', { anchor: 'Dividends' })]);
    chart.load(bars);
    await settle();
    expect(loadEvents).toHaveBeenCalledTimes(1);
    await settle();
    expect(loadEvents).toHaveBeenCalledTimes(1);
    chart.load(bars);
    await settle();
    expect(loadEvents).toHaveBeenCalledTimes(2);
  });

  it('loads statements for financial indicators, per symbol, once they are needed', async () => {
    const bars = makeBars(10);
    const fund = (revenue: number[]): FundamentalsData => ({
      quarterly: {
        income: {
          periods: [bars.time[0]! - 86_400, bars.time[5]!],
          availableAt: [bars.time[0]! - 86_400, bars.time[5]!],
          rows: { 'Total Revenue': revenue },
        },
      },
    });
    const responses: Record<string, FundamentalsData | null> = {
      AAPL: fund([100, 200]),
      MSFT: null,
    };
    const loadFundamentals = vi.fn((symbol: string) => Promise.resolve(responses[symbol] ?? null));
    const { chart, log, ctl } = setup({ loadFundamentals });
    const sma = inst('sma', { length: 5 });
    ctl.sync([sma]);
    chart.load(bars);
    await settle();
    // Only financial indicators need statements.
    expect(loadFundamentals).not.toHaveBeenCalled();

    const revenue = inst('fin-revenue');
    ctl.sync([sma, revenue]);
    await settle();
    expect(loadFundamentals.mock.calls).toEqual([['AAPL']]);
    const sent = log.filter((m) => m.type === 'context').at(-1)!;
    expect(sent).toMatchObject({
      context: {
        fundamentals: {
          quarterly: { income: { periods: [bars.time[0]! - 86_400, bars.time[5]!] } },
        },
      },
    });
    const study = chart.studies.get(revenue.id)!;
    expect(useIndicatorRuntime.getState().status[revenue.id]).toEqual({ state: 'ok' });
    // Forward-filled: bars 5..9 show the second period, the rest the first.
    expect(study.values.revenue!.slice(0, 5)).toEqual(new Array(5).fill(100));
    expect(study.values.revenue!.slice(5)).toEqual(new Array(5).fill(200));

    // A symbol without statements computes once and reports the error.
    chart.symbol = 'MSFT';
    chart.load(bars);
    await settle();
    expect(loadFundamentals.mock.calls).toEqual([['AAPL'], ['MSFT']]);
    expect(useIndicatorRuntime.getState().status[revenue.id]).toMatchObject({
      state: 'error',
      message: /No quarterly revenue/,
    });

    // Back to statements, then a fetch failure shows on the instance (not
    // endless "loading"), and the next reset retries it.
    chart.symbol = 'AAPL';
    chart.load(bars);
    await settle();
    expect(useIndicatorRuntime.getState().status[revenue.id]).toEqual({ state: 'ok' });
    loadFundamentals.mockRejectedValueOnce(new Error('provider down'));
    chart.symbol = 'MSFT';
    chart.load(bars);
    await settle();
    expect(useIndicatorRuntime.getState().status[revenue.id]).toMatchObject({
      state: 'error',
      message: /Could not load financial statements: provider down/,
    });
    chart.load(bars);
    await settle();
    expect(useIndicatorRuntime.getState().status[revenue.id]).toMatchObject({
      state: 'error',
      message: /No quarterly revenue/,
    });
  });

  it('shows the no-data error for financial indicators on an expression or spread', async () => {
    const bars = makeBars(10);
    const loadFundamentals = vi.fn(() => Promise.resolve(null));
    const { chart, ctl } = setup({ loadFundamentals });
    chart.symbol = 'AAPL/MSFT';
    const revenue = inst('fin-revenue');
    ctl.sync([revenue]);
    chart.load(bars);
    await settle();
    // No statements to fetch, yet the instance resolves instead of loading forever.
    expect(loadFundamentals).not.toHaveBeenCalled();
    expect(useIndicatorRuntime.getState().status[revenue.id]).toMatchObject({
      state: 'error',
      message: /No quarterly revenue/,
    });
  });

  describe('options data', () => {
    const term = (partial = false, iv = 0.3): LoadedOptionsTerm => ({
      partial,
      data: {
        asOf: START,
        spot: 100,
        horizonDays: 30,
        expiries: [
          { t: START + 7 * DAY, days: 7, iv },
          { t: START + 30 * DAY, days: 30, iv: iv - 0.05 },
        ],
      },
    });
    const bars = makeBars(10);
    const status = (id: string) => useIndicatorRuntime.getState().status[id];
    const flush = () => vi.advanceTimersByTimeAsync(0);

    beforeEach(() => vi.useFakeTimers());
    afterEach(() => vi.useRealTimers());

    it('loads once an indicator needs it, draws the cone and patches it with live ticks', async () => {
      const loadOptions = vi.fn((_s: string, _h: number) => Promise.resolve(term()));
      const { chart, log, ctl, frame } = setup({ loadOptions });
      const sma = inst('sma', { length: 5 });
      ctl.sync([sma]);
      chart.load(bars);
      await flush();
      // Only options indicators need the term structure.
      expect(loadOptions).not.toHaveBeenCalled();

      const oem = inst('expected-move-cone');
      ctl.sync([sma, oem]);
      await flush();
      expect(loadOptions.mock.calls).toEqual([['AAPL', 30]]);
      expect(log.filter((m) => m.type === 'context').at(-1)).toMatchObject({
        context: { options: { asOf: START, expiries: [{ days: 7, iv: 0.3 }, { days: 30 }] } },
      });
      expect(status(oem.id)).toEqual({ state: 'ok' });
      const study = chart.studies.get(oem.id)!;
      const last = bars.close[9]!;
      expect(study.cones!['cone']!.spot).toBe(last);
      expect(Array.from(study.cones!['cone']!.t)).toEqual([START + 7 * DAY, START + 30 * DAY]);
      expect(study.cones!['cone']!.upper[0]).toBeCloseTo(last * (1 + 0.3 * Math.sqrt(7 / 365)), 9);

      // A live tick patches the cone along with the (empty) values.
      chart.tick({ ...makeBar(9), close: last + 4 });
      frame();
      await flush();
      expect(study.patches.at(-1)!.cones!['cone']!.spot).toBe(last + 4);
    });

    it('asks for the largest horizon and refetches only when it grows or the symbol changes', async () => {
      const loadOptions = vi.fn((_s: string, _h: number) => Promise.resolve(term()));
      const { chart, ctl } = setup({ loadOptions });
      const month = inst('expected-move-cone');
      ctl.sync([month]);
      chart.load(bars);
      await flush();
      const quarter = inst('expected-move-cone', { horizon: '3m' });
      ctl.sync([month, quarter]);
      await flush();
      expect(loadOptions.mock.calls).toEqual([
        ['AAPL', 30],
        ['AAPL', 90],
      ]);
      // A smaller need keeps what is loaded.
      ctl.sync([month]);
      await flush();
      expect(loadOptions).toHaveBeenCalledTimes(2);
      chart.symbol = 'MSFT';
      chart.load(bars);
      await flush();
      expect(loadOptions.mock.calls.at(-1)).toEqual(['MSFT', 30]);
    });

    it('refreshes every 5 minutes and retries a partial answer once after 5 seconds', async () => {
      const loadOptions = vi
        .fn<(s: string, h: number) => Promise<LoadedOptionsTerm>>()
        .mockResolvedValueOnce(term(true))
        .mockResolvedValue(term(true, 0.31));
      const { chart, ctl } = setup({ loadOptions });
      const oem = inst('expected-move-cone');
      ctl.sync([oem]);
      chart.load(bars);
      await flush();
      // Partial: usable at once.
      expect(status(oem.id)).toEqual({ state: 'ok' });
      expect(loadOptions).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(OPTIONS_RETRY_MS);
      expect(loadOptions).toHaveBeenCalledTimes(2);
      expect(chart.studies.get(oem.id)!.cones!['cone']!.upper[0]).toBeGreaterThan(0);
      // Still partial: no second retry, only the regular refresh...
      await vi.advanceTimersByTimeAsync(OPTIONS_RETRY_MS * 3);
      expect(loadOptions).toHaveBeenCalledTimes(2);
      await vi.advanceTimersByTimeAsync(OPTIONS_REFRESH_MS - OPTIONS_RETRY_MS * 3);
      expect(loadOptions).toHaveBeenCalledTimes(3);
      // ...whose own partial answer gets its one retry.
      await vi.advanceTimersByTimeAsync(OPTIONS_RETRY_MS);
      expect(loadOptions).toHaveBeenCalledTimes(4);
      ctl.destroy();
      await vi.advanceTimersByTimeAsync(OPTIONS_REFRESH_MS * 2);
      expect(loadOptions).toHaveBeenCalledTimes(4);
    });

    it('keeps the data when a refresh fails', async () => {
      const loadOptions = vi
        .fn<(s: string, h: number) => Promise<LoadedOptionsTerm>>()
        .mockResolvedValueOnce(term())
        .mockRejectedValueOnce(new Error('provider down'))
        .mockResolvedValue(term());
      const { chart, ctl } = setup({ loadOptions });
      const oem = inst('expected-move-cone');
      ctl.sync([oem]);
      chart.load(bars);
      await flush();
      await vi.advanceTimersByTimeAsync(OPTIONS_REFRESH_MS);
      expect(loadOptions).toHaveBeenCalledTimes(2);
      expect(status(oem.id)).toEqual({ state: 'ok' });
      await vi.advanceTimersByTimeAsync(OPTIONS_REFRESH_MS);
      expect(loadOptions).toHaveBeenCalledTimes(3);
    });

    it('shows why options are missing instead of loading forever, and retries on the next reset', async () => {
      const loadOptions = vi
        .fn<(s: string, h: number) => Promise<LoadedOptionsTerm>>()
        .mockRejectedValueOnce(new OptionsUnavailableError('Yahoo'))
        .mockRejectedValueOnce(new NoListedOptionsError())
        .mockRejectedValueOnce(new Error('503 down'))
        .mockResolvedValue(term());
      const { chart, ctl } = setup({ loadOptions });
      const oem = inst('expected-move-cone');
      ctl.sync([oem]);
      chart.load(bars);
      await flush();
      expect(status(oem.id)).toEqual({
        state: 'error',
        message: 'Options data is not available from Yahoo',
      });
      chart.load(bars);
      await flush();
      expect(status(oem.id)).toEqual({ state: 'error', message: 'No listed options' });
      chart.load(bars);
      await flush();
      expect(status(oem.id)).toEqual({
        state: 'error',
        message: 'Could not load options data: 503 down',
      });
      chart.load(bars);
      await flush();
      expect(status(oem.id)).toEqual({ state: 'ok' });
      // No timers while failing: nothing else was requested.
      expect(loadOptions).toHaveBeenCalledTimes(4);
    });

    it('reports imported and expression symbols and replay without fetching', async () => {
      const loadOptions = vi.fn((_s: string, _h: number) => Promise.resolve(term()));
      let replaying = false;
      const { chart, ctl } = setup({ loadOptions, replay: () => replaying });
      const oem = inst('expected-move-cone');
      chart.symbol = 'LOCAL:ACME';
      ctl.sync([oem]);
      chart.load(bars);
      await flush();
      expect(status(oem.id)).toMatchObject({ state: 'error', message: /LOCAL/ });
      chart.symbol = 'BREADTH:SP500.ABOVE50';
      chart.load(bars);
      await flush();
      expect(status(oem.id)).toMatchObject({ state: 'error', message: /BREADTH/ });
      chart.symbol = 'AAPL/MSFT';
      chart.load(bars);
      await flush();
      expect(status(oem.id)).toMatchObject({ state: 'error', message: /expressions/ });
      expect(loadOptions).not.toHaveBeenCalled();

      chart.symbol = 'AAPL';
      replaying = true;
      chart.load(bars);
      await flush();
      expect(status(oem.id)).toEqual({
        state: 'error',
        message: 'Options data is not available in replay',
      });
      expect(loadOptions).not.toHaveBeenCalled();
      // Replay stops: the next reset fetches.
      replaying = false;
      chart.load(bars);
      await flush();
      expect(loadOptions.mock.calls).toEqual([['AAPL', 30]]);
      expect(status(oem.id)).toEqual({ state: 'ok' });
    });

    it('does not load for instances that are not shown, and loads when one is shown again', async () => {
      const loadOptions = vi.fn((_s: string, _h: number) => Promise.resolve(term()));
      const { chart, ctl } = setup({ loadOptions });
      const off = inst('expected-move-cone', {}, { visible: false });
      ctl.sync([off]);
      chart.load(bars);
      await flush();
      expect(loadOptions).not.toHaveBeenCalled();
      // Shown: fetched.
      ctl.sync([{ ...off, visible: true }]);
      await flush();
      expect(loadOptions.mock.calls).toEqual([['AAPL', 30]]);
      // Hidden again (also by the global hide button): the data is dropped, no timer is left.
      ctl.sync([off]);
      await vi.advanceTimersByTimeAsync(OPTIONS_REFRESH_MS * 2);
      expect(loadOptions).toHaveBeenCalledTimes(1);
      ctl.sync([{ ...off, visible: true }]);
      await flush();
      expect(loadOptions).toHaveBeenCalledTimes(2);
      ctl.setHidden(true);
      await vi.advanceTimersByTimeAsync(OPTIONS_REFRESH_MS * 2);
      expect(loadOptions).toHaveBeenCalledTimes(2);
      ctl.setHidden(false);
      await flush();
      expect(loadOptions).toHaveBeenCalledTimes(3);
    });

    it('does not load while the interval hides the instance, and loads when it is shown again', async () => {
      const loadOptions = vi.fn((_s: string, _h: number) => Promise.resolve(term()));
      const { chart, ctl } = setup({ loadOptions });
      const oem = inst('expected-move-cone', {}, { visibility: daysOnly() });
      chart.interval = '1h';
      ctl.sync([oem]);
      chart.load(makeBars(10, 3600));
      await flush();
      expect(loadOptions).not.toHaveBeenCalled();
      chart.interval = '1D';
      chart.load(bars);
      await flush();
      expect(loadOptions.mock.calls).toEqual([['AAPL', 30]]);
    });

    it('sends the dropped options with the bars of a reset, not before them', async () => {
      const { chart, log, ctl } = setup({
        loadOptions: vi.fn((_s: string, _h: number) => Promise.resolve(term())),
      });
      const oem = inst('expected-move-cone');
      ctl.sync([oem]);
      chart.load(bars);
      await flush();
      expect(status(oem.id)).toEqual({ state: 'ok' });
      const from = log.length;
      chart.symbol = 'LOCAL:ACME';
      chart.load(bars);
      await flush();
      const sent = log.slice(from);
      const barsAt = sent.findIndex((m) => m.type === 'bars');
      expect(barsAt).toBeGreaterThanOrEqual(0);
      // No context message ahead of the bars; the bars carry it.
      expect(sent.slice(0, barsAt).filter((m) => m.type === 'context')).toEqual([]);
      expect(sent[barsAt]).toMatchObject({ context: { options: null } });
      expect(status(oem.id)).toMatchObject({ state: 'error', message: /LOCAL/ });
    });

    it('waits without an options loader and clears the data when the last user is removed', async () => {
      const loadOptions = vi.fn((_s: string, _h: number) => Promise.resolve(term()));
      const none = setup();
      const oem = inst('expected-move-cone');
      none.ctl.sync([oem]);
      none.chart.load(bars);
      await flush();
      expect(status(oem.id)).toEqual({ state: 'waiting', data: 'options' });
      none.ctl.destroy();

      const { chart, log, ctl } = setup({ loadOptions });
      const mine = inst('expected-move-cone');
      ctl.sync([mine]);
      chart.load(bars);
      await flush();
      ctl.sync([]);
      await flush();
      expect(log.filter((m) => m.type === 'context').at(-1)).toMatchObject({
        context: { options: null },
      });
      // No timer is left to refetch for nobody.
      await vi.advanceTimersByTimeAsync(OPTIONS_REFRESH_MS * 2);
      expect(loadOptions).toHaveBeenCalledTimes(1);
    });
  });

  it('WorkerCore applies a context sent with bars in one computation', () => {
    const out: FromWorker[] = [];
    const core = new WorkerCore((m) => out.push(m));
    core.handle({ type: 'add', spec: { id: 'v', type: 'vwap' } });
    core.handle({ type: 'bars', revision: 1, bars: makeBars(30, 3600) });
    out.length = 0;
    core.handle({
      type: 'bars',
      revision: 2,
      bars: makeBars(30, 3600),
      context: { timezone: 'America/New_York', intervalSeconds: 3600 },
    });
    const results = out.filter((m) => m.type === 'results');
    expect(results).toHaveLength(1);
    // Same as computing with the context known from the start.
    const ref: FromWorker[] = [];
    const fresh = new WorkerCore((m) => ref.push(m));
    fresh.handle({
      type: 'context',
      context: { timezone: 'America/New_York', intervalSeconds: 3600 },
    });
    fresh.handle({ type: 'add', spec: { id: 'v', type: 'vwap' } });
    fresh.handle({ type: 'bars', revision: 1, bars: makeBars(30, 3600) });
    expect(results[0]).toEqual({ ...ref.filter((m) => m.type === 'results').at(-1)!, revision: 2 });
  });

  it('falls back to the current id for an instance typed with a renamed built-in', async () => {
    const { chart, log, ctl } = setup();
    const old = { ...inst('sma'), type: 'pivots-hl' };
    ctl.sync([old]);
    chart.load(makeBars(30));
    await settle();
    expect(useIndicatorRuntime.getState().status[old.id]?.state).not.toBe('error');
    const added = log.find((m) => m.type === 'add') as { spec: { type: string } } | undefined;
    expect(added?.spec.type).toBe('swing-hl');
  });

  it('reports worker errors for an instance and resyncs bars after a bad tick', async () => {
    const { chart, log, ctl, frame, onError } = setup();
    const bad = { ...inst('sma'), inputs: { length: 'x' } as InputValueMap };
    ctl.sync([bad]);
    chart.load(makeBars(10));
    await settle();
    expect(onError).toHaveBeenCalledWith(expect.stringContaining('SMA'));
    expect(useIndicatorRuntime.getState().status[bad.id]?.state).toBe('error');

    // An index the worker cannot apply makes the controller resend all bars.
    const port = log.length;
    chart.emit('seriesChange', { kind: 'update', revision: chart.seriesRevision, index: 3 });
    frame();
    await settle();
    expect(log.slice(port).map((m) => m.type)).toEqual(['bar', 'bars']);
    expect(onError).toHaveBeenCalledTimes(1);
  });

  it('coalesces resyncs: several bad bars in flight cause one resend', async () => {
    const { chart, log, ctl, frame, onError } = setup();
    ctl.sync([inst('sma', { length: 3 })]);
    chart.load(makeBars(10));
    await settle();
    const port = log.length;
    const revision = chart.seriesRevision;
    chart.emit('seriesChange', { kind: 'update', revision, index: 3 });
    chart.emit('seriesChange', { kind: 'update', revision, index: 5 });
    frame();
    await settle();
    expect(log.slice(port).map((m) => m.type)).toEqual(['bar', 'bar', 'bars']);
    expect(onError).not.toHaveBeenCalled();
  });

  it('gives up after repeated resyncs and reports fatal worker errors once', async () => {
    let port!: ReturnType<typeof manualWorker>;
    const { chart, log, ctl, onError } = setup({
      worker: (l) => (port = manualWorker(l)),
    });
    ctl.sync([inst('sma', { length: 3 })]);
    chart.load(makeBars(10));
    const revision = chart.seriesRevision;
    const resends = () => log.filter((m) => m.type === 'bars').length;
    expect(resends()).toBe(1);
    for (let k = 1; k <= 5; k++) port.reply({ type: 'resync', revision, bars: resends() });
    expect(resends()).toBe(4); // MAX_RESYNCS = 3
    expect(onError).toHaveBeenCalledTimes(1);
    // Fatal (id-less) errors: one toast, no resend loop.
    port.reply({ type: 'error', message: 'Indicator worker failed: boom' });
    port.reply({ type: 'error', message: 'Indicator worker failed: boom' });
    expect(resends()).toBe(4);
    expect(onError).toHaveBeenCalledTimes(1);
  });

  it('reports a fatal error once when the worker crashes', async () => {
    let port!: ReturnType<typeof manualWorker>;
    const { chart, log, ctl, onError } = setup({ worker: (l) => (port = manualWorker(l)) });
    ctl.sync([inst('sma', { length: 3 })]);
    chart.load(makeBars(10));
    port.reply({ type: 'error', message: 'Indicator worker failed: load' });
    port.reply({ type: 'error', message: 'Indicator worker failed: load' });
    port.reply({ type: 'resync', revision: chart.seriesRevision, bars: 1 });
    expect(onError).toHaveBeenCalledTimes(1);
    expect(onError).toHaveBeenCalledWith('Indicator worker failed: load');
    expect(log.filter((m) => m.type === 'bars')).toHaveLength(1);
  });

  it('WorkerCore never throws: handler failures become one fatal error', () => {
    const out: FromWorker[] = [];
    const core = new WorkerCore((m) => out.push(m));
    expect(() => core.handle({ type: 'bars', revision: 1, bars: null as never })).not.toThrow();
    expect(out).toEqual([{ type: 'error', message: expect.stringContaining('Indicator worker') }]);
    out.length = 0;
    core.handle({ type: 'bars', revision: 2, bars: makeBars(5) });
    core.handle({ type: 'bar', revision: 2, index: 9, bar: makeBar(9) });
    expect(out).toEqual([{ type: 'resync', revision: 2, bars: 2 }]);
  });

  it('resends all bars on a history prepend', async () => {
    const { chart, log, ctl } = setup();
    ctl.sync([inst('sma', { length: 3 })]);
    chart.load(makeBars(10));
    await settle();
    const port = log.length;
    chart.seriesRevision++;
    chart.emit('seriesChange', { kind: 'prepend', revision: 2, length: 10, added: 3 });
    expect(log.slice(port)).toMatchObject([{ type: 'bars', revision: 2 }]);
  });

  it('removes instances whose pane the user removed', async () => {
    const { chart, log, ctl } = setup({ lost: true });
    const rsi = addIndicator('rsi')!;
    const ma = addIndicator('sma', { sourceOf: { instanceId: rsi, outputId: 'rsi' } })!;
    const main = addIndicator('ema')!;
    const sync = () => ctl.sync(useIndicatorStore.getState().instances);
    sync();
    const off = useIndicatorStore.subscribe(sync);
    chart.load(makeBars(30));
    await settle();
    expect(chart.studies.get(ma)!.paneId).toBe(`pane-${rsi}`);
    chart.removePane(`pane-${rsi}`);
    expect(useIndicatorStore.getState().instances.map((i) => i.id)).toEqual([main]);
    expect(log.filter((m) => m.type === 'remove').map((m) => 'id' in m && m.id)).toEqual([rsi, ma]);
    expect(useIndicatorRuntime.getState().panes).toEqual({ [main]: 'main' });
    expect(chart.studies.has(ma)).toBe(false); // never re-added on the way
    expect(log.filter((m) => m.type === 'add')).toHaveLength(3);
    // One undo step brings both back, in the pane.
    useHistory.getState().undo();
    expect(chart.studies.get(ma)!.paneId).toBe(`pane-${rsi}`);
    off();
  });

  it('keeps own-pane studies in place across placement changes and undo', async () => {
    const { chart, ctl, onError } = setup();
    const rsi = inst('rsi');
    const ma = inst('sma', { length: 3, source: { instanceId: rsi.id, outputId: 'rsi' } });
    ctl.sync([rsi, ma]);
    chart.load(makeBars(40));
    await settle();
    const pane = `pane-${rsi.id}`;
    expect(chart.studies.get(ma.id)!.paneId).toBe(pane);
    // auto -> own for a pane indicator already in its own pane.
    ctl.sync([{ ...rsi, placement: 'own' }, ma]);
    expect(chart.studies.get(rsi.id)!.paneId).toBe(pane);
    ctl.sync([rsi, ma]);
    // Remove RSI (its SMA keeps the pane alive), then undo.
    ctl.sync([ma]);
    expect(chart.panes).toContain(pane);
    ctl.sync([rsi, ma]);
    await settle();
    expect(onError).not.toHaveBeenCalled();
    expect(chart.studies.get(rsi.id)!.paneId).toBe(pane);
    expect(chart.studies.get(rsi.id)!.revision).toBe(chart.seriesRevision);
  });

  it('re-adds studies after the chart cleared them (setState)', async () => {
    const { chart, log, ctl, onError } = setup();
    const rsi = inst('rsi');
    const ema = inst('ema');
    ctl.sync([rsi, ema]);
    chart.load(makeBars(40));
    await settle();
    const port = log.length;
    chart.clearStudies();
    expect(chart.studies.get(rsi.id)!.paneId).toBe(`pane-${rsi.id}`);
    expect(chart.studies.get(ema.id)!.paneId).toBe('main');
    expect(log.slice(port).map((m) => m.type)).toEqual(['remove', 'remove', 'add', 'add']);
    await settle();
    expect(chart.studies.get(rsi.id)!.revision).toBe(chart.seriesRevision);
    expect(onError).not.toHaveBeenCalled();
  });

  it('retries a timeframe series that came back empty', async () => {
    const weekly = makeBars(20, 7 * DAY, START - 7 * DAY * 4, 3);
    let calls = 0;
    const feed = stubFeed(() => (calls++ === 0 ? makeBars(0) : weekly));
    const { chart, ctl } = setup({ feed });
    const tf = inst('test_tf_close');
    ctl.sync([tf]);
    chart.load(makeBars(40));
    await settle();
    await settle();
    expect(feed.requests).toHaveLength(1);
    expect(useIndicatorRuntime.getState().status[tf.id]?.state).toBe('waiting');
    chart.load(makeBars(40));
    await settle();
    await settle();
    expect(feed.requests).toHaveLength(2);
    expect(useIndicatorRuntime.getState().status[tf.id]).toEqual({ state: 'ok' });
  });

  /** Serves the newest `cap` bars of `all` before `req.to`, with an honest hasMore. */
  function pagedFeed(all: BarColumns, cap: number, opts: { ignoreTo?: boolean } = {}) {
    const requests: GetBarsRequest[] = [];
    const feed: DataFeed = {
      resolveSymbol: () => Promise.reject(new Error('unused')),
      searchSymbols: () => Promise.resolve([]),
      getBars: async (req) => {
        requests.push(req);
        let end = all.time.length;
        if (req.to !== undefined && !opts.ignoreTo)
          while (end > 0 && all.time[end - 1]! >= req.to) end--;
        const start = Math.max(0, end - Math.min(cap, req.limit));
        const pick = (a: Float64Array) => a.slice(start, end);
        return {
          bars: {
            time: pick(all.time),
            open: pick(all.open),
            high: pick(all.high),
            low: pick(all.low),
            close: pick(all.close),
            volume: pick(all.volume),
          },
          hasMore: start > 0,
        };
      },
      subscribe: () => () => {},
    };
    return { feed, requests };
  }

  const settleMany = async (n = 30) => {
    for (let i = 0; i < n; i++) await settle();
  };

  it('pages older timeframe bars until they cover the chart, then resends them', async () => {
    // 60 weeks from 50 weeks before START; the chart starts 10 weeks before it; 8 bars per request.
    const weekly = makeBars(60, 7 * DAY, START - 7 * DAY * 50, 3);
    const { feed, requests } = pagedFeed(weekly, 8);
    const { chart, log, ctl } = setup({ feed });
    const tf = inst('test_tf_close');
    ctl.sync([tf]);
    const daily = makeBars(40, DAY, START - 70 * DAY);
    chart.load(daily);
    await settleMany();
    // First request, then pages before the oldest bar until it is at or before the chart's first.
    expect(requests.map((r) => r.to)).toEqual([undefined, weekly.time[52], weekly.time[44]]);
    const sent = log.filter((m) => m.type === 'tfBars');
    expect(sent.map((m) => m.bars.time.length)).toEqual([8, 16, 24]);
    expect(Array.from(sent.at(-1)!.bars.time)).toEqual(Array.from(weekly.time.slice(36)));
    const s = chart.studies.get(tf.id)!;
    for (const j of [0, 6, 7, 39]) {
      let k = 0;
      while (k + 1 < weekly.time.length && weekly.time[k + 1]! <= daily.time[j]!) k++;
      expect(s.values.v![j]).toBe(weekly.close[k]);
    }
    expect(useIndicatorRuntime.getState().status[tf.id]).toEqual({ state: 'ok' });
  });

  it('stops paging when nothing older comes back or after the page limit', async () => {
    const weekly = makeBars(60, 7 * DAY, START - 7 * DAY * 50, 3);
    // A provider that ignores `to` (returns the same newest bars) while claiming more.
    const same = pagedFeed(weekly, 8, { ignoreTo: true });
    const a = setup({ feed: same.feed });
    a.ctl.sync([inst('test_tf_close')]);
    a.chart.load(makeBars(40));
    await settleMany();
    expect(same.requests).toHaveLength(2);
    a.ctl.destroy();

    // One bar per request and a chart far older than the series: bounded requests.
    const one = pagedFeed(weekly, 1);
    const b = setup({ feed: one.feed });
    b.ctl.sync([inst('test_tf_close')]);
    b.chart.load(makeBars(400, DAY, START - 400 * DAY));
    await settleMany(60);
    expect(one.requests).toHaveLength(11);
    expect(b.log.filter((m) => m.type === 'tfBars').at(-1)!.bars.time.length).toBe(11);
  });
});

describe('replaceTailColumns', () => {
  it('overwrites from the first fresh time, keeping older bars', () => {
    const cols = makeBars(5);
    const fresh = makeBars(3, DAY, cols.time[3]!);
    const out = replaceTailColumns(cols, fresh, 3)!;
    expect(Array.from(out.time)).toEqual([...Array.from(cols.time.subarray(0, 3)), ...fresh.time]);
  });

  it('replaces everything when the fresh tail starts before the first bar', () => {
    const cols = makeBars(5);
    const fresh = makeBars(9, DAY, cols.time[0]! - 3 * DAY);
    const out = replaceTailColumns(cols, fresh, 9)!;
    expect(Array.from(out.time)).toEqual(Array.from(fresh.time));
  });

  it('refuses a real gap or an empty tail', () => {
    const cols = makeBars(5);
    expect(replaceTailColumns(cols, makeBars(2, DAY, cols.time[4]! + 3 * DAY), 2)).toBeNull();
    expect(replaceTailColumns(cols, makeBars(2), 0)).toBeNull();
  });
});

describe('upsertBar', () => {
  it('updates the last bar, appends a later one and ignores older ones', () => {
    const cols = makeBars(3);
    const t = cols.time[2]!;
    const up = upsertBar(cols, { time: t, open: 1, high: 9, low: 0, close: 5, volume: 7 });
    expect(up).toBe(cols);
    expect([up.close[2], up.high[2], up.volume[2]]).toEqual([5, 9, 7]);
    const app = upsertBar(cols, { time: t + DAY, open: 2, high: 3, low: 1, close: 2, volume: 1 });
    expect(Array.from(app.time)).toEqual([...Array.from(cols.time), t + DAY]);
    expect(app.close[3]).toBe(2);
    expect(upsertBar(cols, { ...makeBar(0), time: cols.time[0]! })).toBe(cols);
  });
});

function makeBar(i: number): Bar {
  return { time: START + i * DAY, open: 1, high: 2, low: 0.5, close: 1.5, volume: 1 };
}

function daysOnly() {
  const r = (enabled: boolean, min: number, max: number) => ({ enabled, min, max });
  return {
    seconds: r(false, 1, 59),
    minutes: r(false, 1, 59),
    hours: r(false, 1, 24),
    days: r(true, 1, 366),
    weeks: r(false, 1, 52),
    months: r(false, 1, 12),
  };
}

/** Feed serving `series[symbol]` and recording live subscriptions. */
function symbolFeed(series: Record<string, BarColumns>) {
  const live = new Map<string, (bar: Bar) => void>();
  const requests: GetBarsRequest[] = [];
  const feed: DataFeed = {
    resolveSymbol: (symbol) =>
      symbol in series
        ? Promise.resolve({ symbol, timezone: null, session: null } as SymbolInfo)
        : Promise.reject(new Error(`Unknown symbol ${symbol}`)),
    searchSymbols: () => Promise.resolve([]),
    getBars: (req) => {
      requests.push(req);
      return Promise.resolve({ bars: series[req.symbol]!, hasMore: false });
    },
    subscribe: (req, _last, onBar) => {
      live.set(req.symbol, onBar);
      return () => live.delete(req.symbol);
    },
  };
  return { feed, live, requests };
}

describe('external symbols', () => {
  const corr = (symbol = 'GOOG') => inst('correlation', { symbol, length: 5 });
  /** Values of the correlation as the runtime computes them on aligned bars. */
  const expected = (chart: BarColumns, ext: BarColumns) => {
    const rt = new IndicatorRuntime();
    rt.add({ id: 'x', type: 'correlation', inputs: { symbol: 'GOOG', length: 5 } });
    rt.setBars(chart);
    rt.setExternal('GOOG', ext);
    const r = rt.result('x')!;
    return Array.from(r.values['cc']!.subarray(0, r.length));
  };

  it('fetches the required symbol, aligns it and computes the indicator', async () => {
    const main = makeBars(60);
    const other = makeBars(60, DAY, START, 5);
    const { feed, requests } = symbolFeed({ GOOG: other });
    const { chart, log, ctl, onError } = setup({ feed });
    const cc = corr();
    ctl.sync([cc]);
    chart.load(main);
    await settle();
    await settle();
    await settle();
    expect(requests.map((r) => r.symbol)).toEqual(['GOOG']);
    expect(log.some((m) => m.type === 'extBars' && m.symbol === 'GOOG')).toBe(true);
    expect(useIndicatorRuntime.getState().status[cc.id]).toEqual({ state: 'ok' });
    expect(chart.studies.get(cc.id)!.values['cc']).toEqual(expected(main, other));
    expect(onError).not.toHaveBeenCalled();
  });

  it('refetches external symbols when the data epoch changes', async () => {
    const main = makeBars(60);
    const { feed, requests } = symbolFeed({ GOOG: makeBars(60, DAY, START, 5) });
    let epoch = 0;
    const { chart, ctl } = setup({ feed, dataEpoch: () => epoch });
    ctl.sync([corr()]);
    chart.load(main);
    for (let i = 0; i < 3; i++) await settle();
    expect(requests).toHaveLength(1);
    chart.load(main);
    for (let i = 0; i < 3; i++) await settle();
    expect(requests).toHaveLength(1);
    epoch = 1;
    chart.load(main);
    for (let i = 0; i < 3; i++) await settle();
    expect(requests).toHaveLength(2);
  });

  it('shows waiting with the symbol until its bars arrive', async () => {
    const other = makeBars(60, DAY, START, 5);
    const gate = symbolFeed({ GOOG: other });
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    const feed: DataFeed = {
      ...gate.feed,
      getBars: async (req) => {
        await held;
        return gate.feed.getBars(req);
      },
    };
    const { chart, ctl } = setup({ feed });
    const cc = corr();
    ctl.sync([cc]);
    chart.load(makeBars(60));
    await settle();
    expect(useIndicatorRuntime.getState().status[cc.id]).toEqual({
      state: 'waiting',
      timeframe: '',
      symbol: 'GOOG',
    });
    release();
    for (let i = 0; i < 4; i++) await settle();
    expect(useIndicatorRuntime.getState().status[cc.id]).toEqual({ state: 'ok' });
  });

  it('keeps dependents in step with live bars of either series', async () => {
    const main = makeBars(60);
    const other = makeBars(60, DAY, START, 5);
    const { feed, live } = symbolFeed({ GOOG: other });
    const { chart, ctl, frame } = setup({ feed });
    const cc = corr();
    ctl.sync([cc]);
    chart.load(main);
    for (let i = 0; i < 4; i++) await settle();
    // Overlay tick on its last bar, then an append on the chart without a new overlay bar.
    const o = live.get('GOOG')!;
    const lastOther = {
      time: other.time[59]!,
      open: other.open[59]!,
      high: other.high[59]! + 3,
      low: other.low[59]!,
      close: other.close[59]! + 2,
      volume: 5,
    };
    o(lastOther);
    frame();
    const next = { time: START + 60 * DAY, open: 100, high: 103, low: 99, close: 101, volume: 9 };
    chart.tick(next);
    frame();
    for (let i = 0; i < 3; i++) await settle();
    expect(useIndicatorRuntime.getState().status[cc.id]).toEqual({ state: 'ok' });
    const study = chart.studies.get(cc.id)!;
    expect(study.length).toBe(61);
    // Reference: a fresh runtime on the final aligned data (the overlay carries forward).
    const rt = new IndicatorRuntime();
    rt.add({ id: 'x', type: 'correlation', inputs: { symbol: 'GOOG', length: 5 } });
    const st = chart.store;
    const cols = (k: keyof BarColumns) => st[k].slice(0, 61);
    rt.setBars({
      time: cols('time'),
      open: cols('open'),
      high: cols('high'),
      low: cols('low'),
      close: cols('close'),
      volume: cols('volume'),
    });
    const ext = (k: keyof BarColumns) => {
      const a = new Float64Array(61);
      a.set(other[k]);
      a[59] = k === 'close' ? lastOther.close : k === 'high' ? lastOther.high : a[59]!;
      a[60] = a[59]!;
      return a;
    };
    rt.setExternal('GOOG', {
      time: cols('time'),
      open: ext('open'),
      high: ext('high'),
      low: ext('low'),
      close: ext('close'),
      volume: ext('volume'),
    });
    expect(study.values['cc']).toEqual(Array.from(rt.result('x')!.values['cc']!.subarray(0, 61)));
  });

  it('errors on brick charts and for symbols that fail to load', async () => {
    const other = makeBars(60, DAY, START, 5);
    const { feed } = symbolFeed({ GOOG: other });
    const brick = setup({ feed, chartType: () => 'renko' });
    const cc = corr();
    brick.ctl.sync([cc]);
    brick.chart.load(makeBars(60));
    await settle();
    await settle();
    expect(useIndicatorRuntime.getState().status[cc.id]).toEqual({
      state: 'error',
      message: 'GOOG: External symbols are not available on this chart type',
    });

    useIndicatorRuntime.setState({ status: {}, panes: {}, tick: 0 });
    const bad = setup({ feed });
    const nope = corr('NOPE');
    bad.ctl.sync([nope]);
    bad.chart.load(makeBars(60));
    for (let i = 0; i < 4; i++) await settle();
    expect(useIndicatorRuntime.getState().status[nope.id]).toEqual({
      state: 'error',
      message: 'NOPE: Unknown symbol NOPE',
    });
    expect(bad.onError).toHaveBeenCalledWith('Could not load NOPE: Unknown symbol NOPE');
  });

  it('computes an SMA sourced from an overlay symbol', async () => {
    const other = makeBars(60, DAY, START, 5);
    const { feed } = symbolFeed({ GOOG: other });
    const { chart, ctl } = setup({ feed });
    const ma = inst('sma', {
      length: 3,
      source: { instanceId: 'sym:GOOG', outputId: 'close' },
    });
    ctl.sync([ma]);
    chart.load(makeBars(60));
    for (let i = 0; i < 4; i++) await settle();
    expect(useIndicatorRuntime.getState().status[ma.id]).toEqual({ state: 'ok' });
    expect(chart.studies.get(ma.id)!.spec.title).toBe('SMA 3 GOOG: Close');
    expect(chart.studies.get(ma.id)!.values['ma']).toEqual(
      reference('sma', { length: 3 }, other, 'ma'),
    );
  });
});

describe('user script instances', () => {
  const UT = 'user:ctl-test';
  const stub = () =>
    defineIndicator({
      id: UT,
      name: 'Ctl',
      shortName: 'CTL',
      category: 'other',
      overlay: true,
      inputs: {},
      outputs: [{ type: 'plot', id: 'v', title: 'V', kind: 'line', color: '#fff' }],
      setup: () => (c) => c.set('v', c.close[c.i]!),
    });
  const status = (id: string) => useIndicatorRuntime.getState().status[id];

  it('uses the script problem message for a missing definition', () => {
    defaultRegistry.unregister(UT);
    const { ctl } = setup();
    const a = { ...inst('sma'), id: 'u_gone', type: UT };
    useScriptsStore.setState({ scripts: [], loaded: true });
    ctl.sync([a]);
    expect(status(a.id)).toEqual({ state: 'error', message: 'Script deleted' });
    // Scripts not loaded yet: no error (the load syncs again).
    useScriptsStore.setState({ scripts: [], loaded: false });
    ctl.sync([a]);
    expect(status(a.id)).toBeUndefined();
    const b = { ...a, id: 'u_gone2', type: 'nope' };
    ctl.sync([b]);
    expect(status(b.id)).toEqual({ state: 'error', message: 'Unknown indicator "nope"' });
  });

  it('script results do not reset the indicator worker resync budget', () => {
    defaultRegistry.unregister(UT);
    defaultRegistry.register(stub());
    let port!: ReturnType<typeof manualWorker>;
    const { chart, log, ctl, onError } = setup({ worker: (l) => (port = manualWorker(l)) });
    const sma = inst('sma', { length: 3 });
    const user = createInstance(getIndicator(UT)!, undefined);
    ctl.sync([sma, user]);
    chart.load(makeBars(10));
    const revision = chart.seriesRevision;
    const resends = () => log.filter((m) => m.type === 'bars').length;
    const tick = (id: string) =>
      port.reply({
        type: 'results',
        revision,
        length: 10,
        changes: [
          { id, from: 9, status: { state: 'ok' }, values: { v: new Float64Array(1) }, colors: {} },
        ],
      });
    for (let k = 1; k <= 5; k++) {
      port.reply({ type: 'resync', revision, bars: resends() });
      tick(user.id); // a sandbox's live tick in between
    }
    expect(resends()).toBe(4); // MAX_RESYNCS = 3
    expect(onError).toHaveBeenCalledTimes(1);
    defaultRegistry.unregister(UT);
  });

  it('built-in results still reset the resync budget', () => {
    let port!: ReturnType<typeof manualWorker>;
    const { chart, log, ctl, onError } = setup({ worker: (l) => (port = manualWorker(l)) });
    const sma = inst('sma', { length: 3 });
    ctl.sync([sma]);
    chart.load(makeBars(10));
    const revision = chart.seriesRevision;
    const resends = () => log.filter((m) => m.type === 'bars').length;
    for (let k = 1; k <= 5; k++) {
      port.reply({ type: 'resync', revision, bars: resends() });
      port.reply({
        type: 'results',
        revision,
        length: 10,
        changes: [
          {
            id: sma.id,
            from: 9,
            status: { state: 'ok' },
            values: { ma: new Float64Array(1) },
            colors: {},
          },
        ],
      });
    }
    expect(resends()).toBe(6);
    expect(onError).not.toHaveBeenCalled();
  });

  it('keeps the cap when a broken script comes back while others took the slots', () => {
    const A = 'user:ctl-a';
    const B = 'user:ctl-b';
    const stubOf = (id: string) => ({ ...stub(), id });
    for (const t of [A, B]) {
      defaultRegistry.unregister(t);
      defaultRegistry.register(stubOf(t));
    }
    useScriptsStore.setState({ scripts: [], loaded: true });
    const { chart, ctl, log } = setup({ worker: manualWorker });
    const bs = Array.from({ length: 7 }, () => createInstance(getIndicator(B)!, undefined));
    ctl.sync(bs);
    // B breaks: its instances stay listed but hold no slot.
    defaultRegistry.unregister(B);
    ctl.sync(bs);
    const as = Array.from({ length: MAX_SCRIPT_INSTANCES_PER_CHART }, () =>
      createInstance(getIndicator(A)!, undefined),
    );
    const list = [...bs, ...as];
    ctl.sync(list);
    for (const a of as) expect(chart.studies.has(a.id)).toBe(true);
    // B is fixed: no room, so its instances leave the chart and show the cap.
    defaultRegistry.register(stubOf(B));
    log.length = 0;
    ctl.sync(list);
    for (const a of as) expect(chart.studies.has(a.id)).toBe(true);
    for (const b of bs) {
      expect(chart.studies.has(b.id)).toBe(false);
      expect(status(b.id)).toEqual({ state: 'error', message: SCRIPT_INSTANCE_CAP_MESSAGE });
    }
    expect(log.filter((m) => m.type === 'remove')).toHaveLength(bs.length);
    // Room again: one B is added afresh.
    log.length = 0;
    ctl.sync(list.filter((i) => i.id !== as[0]!.id));
    expect(chart.studies.has(bs[0]!.id)).toBe(true);
    expect(chart.studies.has(bs[1]!.id)).toBe(false);
    expect(log.filter((m) => m.type === 'add').map((m) => m.type === 'add' && m.spec.id)).toEqual([
      bs[0]!.id,
    ]);
    for (const t of [A, B]) defaultRegistry.unregister(t);
  });

  it('refuses the instance over the per-chart cap', () => {
    defaultRegistry.unregister(UT);
    defaultRegistry.register(stub());
    const { chart, ctl } = setup();
    const list = Array.from({ length: MAX_SCRIPT_INSTANCES_PER_CHART + 1 }, () =>
      createInstance(getIndicator(UT)!, undefined),
    );
    ctl.sync(list);
    for (const i of list.slice(0, MAX_SCRIPT_INSTANCES_PER_CHART))
      expect(chart.studies.has(i.id)).toBe(true);
    const over = list[MAX_SCRIPT_INSTANCES_PER_CHART]!;
    expect(chart.studies.has(over.id)).toBe(false);
    expect(status(over.id)).toEqual({ state: 'error', message: SCRIPT_INSTANCE_CAP_MESSAGE });
    // Room again after a removal.
    ctl.sync(list.slice(1));
    expect(chart.studies.has(over.id)).toBe(true);
    defaultRegistry.unregister(UT);
  });
});

describe('resync after a live-connection outage', () => {
  const settleMany = async (n = 6) => {
    for (let i = 0; i < n; i++) await settle();
  };
  interface LiveSub {
    req: SubscribeRequest;
    last: Bar | null;
    onBar: (bar: Bar) => void;
    onResync: (() => void) | undefined;
    closed: boolean;
  }
  /** Feed serving `serve(req)` per request and recording subscriptions (with their resync listeners). */
  function liveFeed(serve: (req: GetBarsRequest) => BarColumns | Promise<BarColumns>) {
    const requests: GetBarsRequest[] = [];
    const subs: LiveSub[] = [];
    const feed: DataFeed = {
      resolveSymbol: (symbol) =>
        Promise.resolve({ symbol, timezone: null, session: null } as SymbolInfo),
      searchSymbols: () => Promise.resolve([]),
      getBars: async (req) => {
        requests.push(req);
        return { bars: await serve(req), hasMore: false };
      },
      subscribe: (req, last, onBar, onResync) => {
        const sub: LiveSub = { req, last, onBar, onResync, closed: false };
        subs.push(sub);
        return () => {
          sub.closed = true;
        };
      },
    };
    return { feed, requests, subs };
  }
  const tail = (c: BarColumns, n: number): BarColumns => ({
    time: c.time.slice(-n),
    open: c.open.slice(-n),
    high: c.high.slice(-n),
    low: c.low.slice(-n),
    close: c.close.slice(-n),
    volume: c.volume.slice(-n),
  });
  /** `c` padded to `n` rows by carrying its last bar forward (as the as-of join does). */
  const carry = (c: BarColumns, n: number): BarColumns => {
    const pad = (a: Float64Array) => {
      const out = new Float64Array(n);
      out.set(a.subarray(0, Math.min(n, a.length)));
      out.fill(a[a.length - 1]!, a.length);
      return out;
    };
    return {
      time: c.time,
      open: pad(c.open),
      high: pad(c.high),
      low: pad(c.low),
      close: pad(c.close),
      volume: pad(c.volume),
    };
  };
  /** Correlation values as the runtime computes them on aligned bars. */
  const expectedCc = (chart: BarColumns, extRaw: BarColumns) => {
    const ext = { ...carry(extRaw, chart.time.length), time: chart.time };
    const rt = new IndicatorRuntime();
    rt.add({ id: 'x', type: 'correlation', inputs: { symbol: 'GOOG', length: 5 } });
    rt.setBars(chart);
    rt.setExternal('GOOG', ext);
    const r = rt.result('x')!;
    return Array.from(r.values['cc']!.subarray(0, r.length));
  };
  const corr = () => inst('correlation', { symbol: 'GOOG', length: 5 });

  it('backfills an external symbol from a fresh tail and resubscribes from its last bar', async () => {
    const main = makeBars(62);
    // Two bars closed and the last known one was revised while the connection was down.
    const grown = makeBars(62, DAY, START, 5);
    const data = makeBars(60, DAY, START, 5);
    const { feed, requests, subs } = liveFeed((req) => (req.fresh ? tail(grown, 5) : data));
    const { chart, log, ctl } = setup({ feed });
    const cc = corr();
    ctl.sync([cc]);
    chart.load(main);
    await settleMany();
    expect(subs).toHaveLength(1);
    expect(subs[0]!.last!.time).toBe(data.time[59]);
    const before = chart.studies.get(cc.id)!.values['cc']!;
    expect(before).toEqual(expectedCc(main, data));

    subs[0]!.onResync!();
    await settleMany();
    const fresh = requests.filter((r) => r.fresh);
    expect(fresh).toHaveLength(1);
    expect(fresh[0]!.symbol).toBe('GOOG');
    expect(fresh[0]!.limit).toBeGreaterThanOrEqual(3);
    expect(log.filter((m) => m.type === 'extBars' && m.symbol === 'GOOG').length).toBeGreaterThan(
      1,
    );
    expect(chart.studies.get(cc.id)!.values['cc']).toEqual(expectedCc(main, grown));
    expect(subs).toHaveLength(2);
    expect(subs[0]!.closed).toBe(true);
    expect(subs[1]!.closed).toBe(false);
    expect(subs[1]!.last!.time).toBe(grown.time[61]);
    expect(subs[1]!.last!.high).toBe(grown.high[61]);
    expect(subs[1]!.onResync).toBeTypeOf('function');
  });

  it('serializes resyncs and ignores one that finishes after the symbol was removed', async () => {
    const main = makeBars(62);
    const grown = makeBars(62, DAY, START, 5);
    let release!: () => void;
    let gate: Promise<void> | null = null;
    const { feed, requests, subs } = liveFeed(async (req) => {
      if (!req.fresh) return makeBars(60, DAY, START, 5);
      await gate;
      return tail(grown, 5);
    });
    const { chart, ctl } = setup({ feed });
    const cc = corr();
    ctl.sync([cc]);
    chart.load(main);
    await settleMany();
    gate = new Promise<void>((r) => (release = r));
    subs[0]!.onResync!();
    subs[0]!.onResync!();
    subs[0]!.onResync!();
    await settleMany();
    expect(requests.filter((r) => r.fresh)).toHaveLength(1);
    release();
    await settleMany();
    // One more pass for the requests that arrived meanwhile, not one per call.
    expect(requests.filter((r) => r.fresh)).toHaveLength(2);

    gate = new Promise<void>((r) => (release = r));
    const n = subs.length;
    subs.at(-1)!.onResync!();
    await settleMany();
    ctl.sync([]);
    release();
    await settleMany();
    expect(subs).toHaveLength(n);
    expect(subs.every((s) => s.closed)).toBe(true);
  });

  it('replaces an external symbol in place when the fresh tail starts before its first bar', async () => {
    const main = makeBars(62);
    const longer = makeBars(64, DAY, START - 4 * DAY, 5);
    const { feed, requests, subs } = liveFeed((req) =>
      req.fresh ? longer : makeBars(60, DAY, START, 5),
    );
    const { chart, log, ctl } = setup({ feed });
    ctl.sync([corr()]);
    chart.load(main);
    await settleMany();
    const sent = log.filter((m) => m.type === 'extBars' && m.symbol === 'GOOG').length;
    subs[0]!.onResync!();
    await settleMany();
    expect(requests.filter((r) => r.fresh)).toHaveLength(1); // no reload
    expect(log.filter((m) => m.type === 'extBars' && m.symbol === 'GOOG').length).toBeGreaterThan(
      sent,
    );
    expect(subs).toHaveLength(2);
    expect(subs[0]!.closed).toBe(true);
    expect(subs[1]!.closed).toBe(false);
    expect(subs[1]!.last!.time).toBe(longer.time[63]);
  });

  it('reloads an external symbol whose fresh bars do not connect', async () => {
    const main = makeBars(62);
    const far = makeBars(4, DAY, START + 100 * DAY, 5);
    const { feed, requests, subs } = liveFeed((req) =>
      req.fresh && requests.filter((r) => r.fresh).length === 1 ? far : makeBars(60, DAY, START, 5),
    );
    const { chart, ctl } = setup({ feed });
    ctl.sync([corr()]);
    chart.load(main);
    await settleMany();
    subs[0]!.onResync!();
    await settleMany();
    // The gap response was not merged; the symbol was refetched fresh and resubscribed.
    expect(requests.filter((r) => r.fresh)).toHaveLength(2);
    expect(subs[0]!.closed).toBe(true);
    expect(subs.at(-1)!.closed).toBe(false);
    expect(subs.at(-1)!.last!.time).toBe(START + 59 * DAY);
  });

  it('backfills a higher-timeframe series and resends it', async () => {
    const weekly0 = makeBars(8, 7 * DAY, START - 100 * DAY, 3);
    const weekly1 = makeBars(10, 7 * DAY, START - 100 * DAY, 3);
    weekly1.close[7] = 777;
    const { feed, requests, subs } = liveFeed((req) => (req.fresh ? tail(weekly1, 3) : weekly0));
    const { chart, log, ctl } = setup({ feed });
    const tf = inst('test_tf_close');
    ctl.sync([tf]);
    const daily = makeBars(40, DAY, START - 70 * DAY);
    chart.load(daily);
    await settleMany();
    expect(subs).toHaveLength(1);
    expect(chart.studies.get(tf.id)!.values.v![39]).toBe(weekly0.close[7]);

    subs[0]!.onResync!();
    await settleMany();
    const fresh = requests.filter((r) => r.fresh);
    expect(fresh).toHaveLength(1);
    expect(fresh[0]!.limit).toBeGreaterThanOrEqual(3);
    const sent = log.filter((m) => m.type === 'tfBars').at(-1)!;
    expect(Array.from(sent.bars.time)).toEqual(Array.from(weekly1.time));
    expect(sent.bars.close[7]).toBe(777);
    // The chart's last day now maps to the newest weekly bar.
    expect(chart.studies.get(tf.id)!.values.v![39]).toBe(weekly1.close[9]);
    expect(subs).toHaveLength(2);
    expect(subs[0]!.closed).toBe(true);
    expect(subs[1]!.last!.time).toBe(weekly1.time[9]);
  });

  it('replaces a higher-timeframe series in place when the fresh tail starts before it', async () => {
    const weekly0 = makeBars(8, 7 * DAY, START - 100 * DAY, 3);
    const weekly1 = makeBars(12, 7 * DAY, START - 100 * DAY - 28 * DAY, 3);
    const { feed, requests, subs } = liveFeed((req) => (req.fresh ? weekly1 : weekly0));
    const { chart, log, ctl } = setup({ feed });
    ctl.sync([inst('test_tf_close')]);
    chart.load(makeBars(40, DAY, START - 70 * DAY));
    await settleMany();
    subs[0]!.onResync!();
    await settleMany();
    expect(requests.filter((r) => r.fresh)).toHaveLength(1); // no reload
    const sent = log.filter((m) => m.type === 'tfBars').at(-1)!;
    expect(Array.from(sent.bars.time)).toEqual(Array.from(weekly1.time));
    expect(subs).toHaveLength(2);
    expect(subs[1]!.last!.time).toBe(weekly1.time[11]);
  });
});

describe('order flow', () => {
  const MIN = 60;
  const T = 1_800_000_000;
  const bars = (n: number) => makeBars(n, MIN, T);

  /** Every bar: 3 bought, 1 sold, both exchanges. */
  const history = () => {
    const t = Array.from({ length: 4 }, (_, i) => T + i * MIN);
    return flowBars({
      t,
      buy: t.map(() => 3),
      sell: t.map(() => 1),
      coverage: t.map(() => 3),
      partial: t.map(() => 0),
      levels: { step: 1, rows: t.map(() => [[100, 3, 1]]) },
      levelsFrom: T + 2 * MIN,
    });
  };

  function start(opts: Parameters<typeof setup>[0] = {}) {
    const flow = fakeFlow(history);
    flow.clock.now = T + 3 * MIN + 30;
    const s = setup({ orderFlow: flow.deps, ...opts });
    s.chart.symbol = 'BTC-USD';
    s.chart.interval = '1m';
    const status = (id: string) => useIndicatorRuntime.getState().status[id];
    const all = async () => {
      for (let i = 0; i < 4; i++) {
        await settle();
        s.frame();
      }
    };
    return { ...s, flow, status, all };
  }

  it('shares one loader, fills the studies and follows the socket', async () => {
    const s = start();
    s.chart.load(bars(4));
    const delta = inst('volume-delta');
    const cvd = inst('cvd');
    s.ctl.sync([delta, cvd]);
    expect(s.status(delta.id)).toEqual({ state: 'waiting', data: 'orderFlow' });
    await s.all();
    expect(s.flow.live()).toHaveLength(1);
    expect(s.flow.queries).toHaveLength(1);
    expect(s.status(delta.id)).toEqual({ state: 'ok' });
    const values = (id: string, key: string) => s.chart.studies.get(id)!.values[key];
    expect(values(cvd.id, 'cvd')).toEqual([2, 4, 6, 8]);

    const last = T + 3 * MIN;
    s.flow.bars({ t: last, buy: { binance: 1 }, sell: {} });
    s.flow.bars({ t: last, buy: { binance: 6 }, sell: {} });
    await s.all();
    expect(values(cvd.id, 'cvd')).toEqual([2, 4, 6, 13]);
    s.ctl.sync([]);
    expect(s.flow.live()).toHaveLength(0);
  });

  it('adds a bar that the socket knows before the history does', async () => {
    const s = start();
    s.chart.load(bars(4));
    const cvd = inst('cvd');
    s.ctl.sync([cvd]);
    await s.all();
    s.chart.tick({ time: T + 4 * MIN, open: 1, high: 2, low: 0, close: 1, volume: 1 });
    s.frame();
    s.flow.bars({ t: T + 4 * MIN, buy: { kraken: 5 }, sell: { kraken: 1 } });
    await s.all();
    expect(s.chart.studies.get(cvd.id)!.values['cvd']).toEqual([2, 4, 6, 8, 12]);
  });

  it('realigns after older bars arrive', async () => {
    const s = start();
    s.chart.load(makeBars(2, MIN, T + 2 * MIN));
    const cvd = inst('cvd');
    s.ctl.sync([cvd]);
    await s.all();
    s.chart.load(bars(4));
    await s.all();
    expect(s.chart.studies.get(cvd.id)!.values['cvd']).toEqual([2, 4, 6, 8]);
  });

  it('says in plain words why there is no data', async () => {
    let replay = false;
    let type: ChartType = 'candles';
    const s = start({ replay: () => replay, chartType: () => type });
    s.chart.load(bars(4));
    const delta = inst('volume-delta');
    s.ctl.sync([delta]);
    await s.all();
    const message = () => {
      const status = s.status(delta.id);
      return status?.state === 'error' ? status.message : status?.state;
    };
    replay = true;
    s.chart.load(bars(4));
    await s.all();
    expect(message()).toBe('Order flow data is not available in replay.');
    expect(s.chart.studies.get(delta.id)!.values['delta']?.every(Number.isNaN)).toBe(true);
    expect(s.flow.live()).toHaveLength(0);
    replay = false;
    type = 'renko';
    s.chart.load(bars(4));
    await s.all();
    expect(message()).toBe('Order flow data is not available on this chart type.');
    type = 'candles';
    s.chart.symbol = 'LOCAL:MINE';
    s.chart.load(bars(4));
    await s.all();
    expect(message()).toContain('LOCAL:');
    s.chart.symbol = 'AAPL';
    s.chart.load(bars(4));
    await s.all();
    s.flow.status({ kind: 'stock', reason: 'not_shared' });
    await s.all();
    expect(message()).toContain('not shared');
  });

  it('feeds the footprint, says where its levels begin and lets go of it', async () => {
    vi.useFakeTimers();
    try {
      const flow = fakeFlow(history);
      flow.clock.now = T + 3 * MIN + 30;
      const s = setup({ orderFlow: flow.deps });
      s.chart.symbol = 'BTC-USD';
      s.chart.interval = '1m';
      s.chart.load(bars(4));
      const fp = inst('footprint');
      s.ctl.sync([fp]);
      await vi.advanceTimersByTimeAsync(500);
      expect(flow.queries[0]).toMatchObject({ levels: 1 });
      expect(s.chart.footprint?.bars.get(T)).toEqual([[100, 3, 1]]);
      expect(useIndicatorRuntime.getState().status[fp.id]).toEqual({ state: 'ok' });
      expect(useIndicatorRuntime.getState().notes?.[fp.id]).toMatch(/^Price levels from /);
      s.ctl.sync([{ ...fp, visible: false }]);
      expect(s.chart.footprint).toBeNull();
      expect(flow.live()).toHaveLength(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('never shows results aligned to the bars before older ones arrived', async () => {
    // Answers only what is asked for, so the older bars are not known in advance.
    const flow = fakeFlow((q) => {
      const t = [0, 1, 2, 3].map((i) => T + i * MIN).filter((x) => x >= q.from!);
      const fill = (v: number) => t.map(() => v);
      return flowBars({
        t,
        buy: fill(3),
        sell: fill(1),
        coverage: fill(3),
        partial: fill(0) as 0[],
      });
    });
    const s = start({ orderFlow: flow.deps });
    s.chart.load(makeBars(2, MIN, T + 2 * MIN));
    const delta = inst('volume-delta');
    s.ctl.sync([delta]);
    await s.all();
    const seen: number[][] = [];
    const set = s.chart.setStudyData.bind(s.chart);
    s.chart.setStudyData = (id, data) => {
      set(id, data);
      seen.push(Array.from(data.values['delta']!.subarray(0, data.length)));
    };
    // The history answer of the two older bars has not arrived yet.
    s.chart.load(bars(4));
    await settle();
    expect(seen[0]).toEqual([NaN, NaN, 2, 2]);
  });
});
