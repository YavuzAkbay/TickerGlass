import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { Chart } from './chart';
import type { SeriesChange, StudyPlotMeta, StudySpec } from './studies/types';
import type {
  Bar,
  BarListener,
  DataFeed,
  GetBarsRequest,
  GetBarsResult,
  SymbolInfo,
  Unsubscribe,
} from './types';

// ---------------------------------------------------------------------------
// Just enough DOM for the Chart constructor; frames never run (no rendering).

class FakeEl {
  className = '';
  id = '';
  innerHTML = '';
  textContent = '';
  tabIndex = 0;
  width = 0;
  height = 0;
  style: Record<string, unknown> = { setProperty: () => undefined };
  children: FakeEl[] = [];
  parent: FakeEl | null = null;
  appendChild(c: FakeEl): FakeEl {
    c.parent = this;
    this.children.push(c);
    return c;
  }
  remove(): void {
    const p = this.parent;
    if (p) p.children.splice(p.children.indexOf(this), 1);
    this.parent = null;
  }
  addEventListener(): void {}
  removeEventListener(): void {}
  getContext(): object {
    return {};
  }
  getBoundingClientRect() {
    return { left: 0, top: 0, width: 800, height: 600 };
  }
}

beforeAll(() => {
  vi.stubGlobal('document', {
    createElement: () => new FakeEl(),
    getElementById: () => null,
    head: new FakeEl(),
  });
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe(): void {}
      disconnect(): void {}
    },
  );
  vi.stubGlobal('requestAnimationFrame', () => 1);
  vi.stubGlobal('cancelAnimationFrame', () => undefined);
});

const DAY = 86_400;

function makeBars(n: number, start: number, price = 100): Bar[] {
  return Array.from({ length: n }, (_, i) => {
    const c = price + Math.sin(i) * 3;
    return {
      time: start + i * DAY,
      open: c - 0.5,
      high: c + 1,
      low: c - 1,
      close: c,
      volume: 1000,
    };
  });
}

function columns(bars: Bar[]) {
  const col = (k: keyof Bar) => Float64Array.from(bars, (b) => b[k]);
  return {
    time: col('time'),
    open: col('open'),
    high: col('high'),
    low: col('low'),
    close: col('close'),
    volume: col('volume'),
  };
}

class FakeFeed implements DataFeed {
  listener: BarListener | null = null;
  resync: (() => void) | null = null;
  requests: GetBarsRequest[] = [];
  subscribes: Array<Bar | null> = [];
  constructor(
    public recent: Bar[],
    private readonly older: Bar[] = [],
  ) {}
  async resolveSymbol(symbol: string): Promise<SymbolInfo> {
    return {
      symbol,
      name: symbol,
      exchange: null,
      exchangeName: null,
      type: null,
      currency: null,
      timezone: 'UTC',
      session: null,
      priceHint: 2,
      minTick: 0.01,
    };
  }
  async searchSymbols() {
    return [];
  }
  async getBars(req: GetBarsRequest): Promise<GetBarsResult> {
    this.requests.push(req);
    if (req.to === undefined && req.limit < this.recent.length)
      return { bars: columns(this.recent.slice(-req.limit)), hasMore: true };
    if (req.to !== undefined) return { bars: columns(this.older), hasMore: false };
    return { bars: columns(this.recent), hasMore: this.older.length > 0 };
  }
  subscribe(
    _req: unknown,
    last: Bar | null,
    onBar: BarListener,
    onResync?: () => void,
  ): Unsubscribe {
    this.subscribes.push(last);
    this.listener = onBar;
    this.resync = onResync ?? null;
    return () => {
      // A re-subscription may already have replaced this listener.
      if (this.listener === onBar) this.listener = null;
    };
  }
  tick(bar: Bar): void {
    this.listener?.(bar);
  }
}

const START = 1_700_006_400; // midnight UTC
const charts: Chart[] = [];

async function load(n = 50, older: Bar[] = [], bars?: Bar[]) {
  const { Chart } = await import('./chart');
  const recent = bars ?? makeBars(n, START);
  const feed = new FakeFeed(recent, older);
  const chart = new Chart(new FakeEl() as unknown as HTMLElement, feed);
  charts.push(chart);
  const changes: SeriesChange[] = [];
  chart.on('seriesChange', (c) => changes.push(c));
  await chart.setSymbol('TEST');
  return { chart, feed, changes, recent };
}

afterEach(() => {
  for (const c of charts.splice(0)) c.destroy();
});

function studySpec(id: string, target: StudySpec['target']): StudySpec {
  return {
    id,
    title: id,
    target,
    outputs: [
      {
        type: 'plot',
        id: 'v',
        title: 'V',
        visible: true,
        kind: 'line',
        colors: ['#fff'],
        lineWidth: 1,
        lineStyle: 'solid',
        base: null,
        offset: 0,
        showLastValue: true,
      },
    ],
    format: 'inherit',
    precision: 2,
    scaleRange: null,
    priceScale: 'pane',
    visible: true,
  };
}

describe('Chart seriesChange', () => {
  it('emits reset on load, then update/append for live bars', async () => {
    const { chart, feed, changes, recent } = await load(50);
    expect(changes).toEqual([{ kind: 'reset', revision: 1, length: 50 }]);
    expect(chart.seriesRevision).toBe(1);
    const last = recent[49]!;
    feed.tick({ ...last, close: last.close + 1 });
    feed.tick({ ...last, time: last.time + DAY });
    expect(changes.slice(1)).toEqual([
      { kind: 'update', revision: 1, index: 49 },
      { kind: 'append', revision: 1, index: 50 },
    ]);
  });

  it('resets for transforms and history prepends, not for plain type switches', async () => {
    const older = makeBars(30, START - 30 * DAY);
    const { chart, feed, changes, recent } = await load(50, older);
    changes.length = 0;
    chart.setChartType('bars');
    expect(changes).toEqual([]);
    chart.setChartType('heikinAshi');
    expect(changes).toEqual([{ kind: 'reset', revision: 2, length: 50 }]);
    const last = recent[49]!;
    feed.tick({ ...last, time: last.time + DAY });
    expect(changes[1]).toEqual({ kind: 'append', revision: 2, index: 50 });
    chart.setChartType('candles');
    expect(changes[2]).toEqual({ kind: 'reset', revision: 3, length: 51 });
    await chart.setVisibleTimeRange(START - 30 * DAY);
    expect(changes[3]).toEqual({ kind: 'prepend', revision: 4, length: 81, added: 30 });
  });

  it('keeps drawing study data shifted across a history prepend', async () => {
    const older = makeBars(30, START - 30 * DAY);
    const { chart, changes } = await load(50, older);
    chart.addStudy(studySpec('ma', { paneId: 'main' }));
    const values = { v: Float64Array.from({ length: 50 }, (_, i) => i) };
    chart.setStudyData('ma', { revision: chart.seriesRevision, length: 50, values, colors: {} });
    changes.length = 0;
    await chart.setVisibleTimeRange(START - 30 * DAY);
    expect(changes).toEqual([{ kind: 'prepend', revision: 2, length: 80, added: 30 }]);
    // Old bar 0 is now bar 30; the new history has no values yet.
    expect(chart.getStudyValues('ma', 30)[0]!.value).toBe(0);
    expect(chart.getStudyValues('ma', 79)[0]!.value).toBe(49);
    expect(chart.getStudyValues('ma', 29)[0]!.value).toBeNaN();
    // Live ticks patch the shifted data; a full compute replaces it.
    chart.updateStudyData('ma', {
      revision: 2,
      from: 79,
      length: 80,
      values: { v: Float64Array.from([7]) },
      colors: {},
    });
    expect(chart.getStudyValues('ma', 79)[0]!.value).toBe(7);
    const full = { v: Float64Array.from({ length: 80 }, () => 1) };
    chart.setStudyData('ma', { revision: 2, length: 80, values: full, colors: {} });
    expect(chart.getStudyValues('ma', 0)[0]!.value).toBe(1);
  });

  it('resets instead of prepending on brick charts', async () => {
    const older = makeBars(30, START - 30 * DAY);
    const { chart, changes } = await load(50, older);
    chart.setChartStyle({ renko: { boxSizeMode: 'fixed', boxSize: 1 } });
    chart.setChartType('renko');
    changes.length = 0;
    await chart.setVisibleTimeRange(START - 30 * DAY);
    expect(changes.map((c) => c.kind)).toEqual(['reset']);
  });

  it('emits tail changes or a reset for brick rebuilds', async () => {
    const { chart, feed, changes, recent } = await load(50);
    chart.setChartStyle({ renko: { boxSizeMode: 'fixed', boxSize: 1 } });
    chart.setChartType('renko');
    const rev = chart.seriesRevision;
    expect(changes.at(-1)).toEqual({ kind: 'reset', revision: rev, length: chart.store.length });
    changes.length = 0;
    const last = recent[49]!;
    let t = last.time;
    let close = last.close;
    let appended = 0;
    for (let k = 0; k < 6; k++) {
      t += DAY;
      close += 2.5;
      const before = chart.store.length;
      feed.tick({ time: t, open: close, high: close, low: close, close, volume: 1 });
      const after = chart.store.length;
      // Each tick either resets or describes exactly the bricks that changed.
      const batch = changes.splice(0);
      if (batch.some((c) => c.kind === 'reset')) {
        expect(batch).toHaveLength(1);
        continue;
      }
      const appends = batch.filter((c) => c.kind === 'append').map((c) => 'index' in c && c.index);
      expect(appends).toEqual(Array.from({ length: after - before }, (_, i) => before + i));
      appended += appends.length;
    }
    expect(appended).toBeGreaterThan(0);
  });
});

describe('live reconnect backfill', () => {
  const settle = () => new Promise((r) => setTimeout(r, 0));
  afterEach(() => vi.useRealTimers());

  it('re-fetches the tail, upserts missed bars and re-subscribes from the corrected bar', async () => {
    const { chart, feed, recent } = await load(50);
    const last = recent[49]!;
    const n0 = chart.store.length;
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime((last.time + 2 * DAY) * 1000);
    // While offline the last bar moved on and three more closed.
    const missed = makeBars(4, last.time, 200).map((b, i) => (i === 0 ? { ...b, high: 999 } : b));
    feed.recent = [...recent.slice(0, 49), ...missed];
    const changes: SeriesChange[] = [];
    chart.on('seriesChange', (c) => changes.push(c));
    feed.requests.length = 0;
    feed.resync?.();
    await settle();

    expect(feed.requests).toHaveLength(1);
    expect(feed.requests[0]).toMatchObject({ fresh: true });
    expect(feed.requests[0]!.to).toBeUndefined();
    expect(feed.requests[0]!.limit).toBeLessThan(500); // bounded tail, not a page reload
    expect(chart.store.length).toBe(n0 + 3);
    expect(chart.store.time[chart.store.length - 1]).toBe(missed[3]!.time);
    expect(chart.store.high[n0 - 1]).toBe(999); // stale H/L/V of the old last bar replaced
    expect(chart.timeScale.baseIndex).toBe(chart.store.length - 1);
    expect(changes.map((c) => c.kind)).toEqual(['reset']);
    // Older bars are untouched and the feed continues from the corrected last bar.
    expect(chart.store.time[0]).toBe(recent[0]!.time);
    expect(feed.subscribes).toHaveLength(2);
    expect(feed.subscribes[1]).toMatchObject({ time: missed[3]!.time });
    expect(feed.listener).not.toBeNull();
    vi.useRealTimers();
  });

  it('drops the result when the chart reloaded meanwhile', async () => {
    const { chart, feed, recent } = await load(50);
    feed.recent = [...recent, ...makeBars(2, recent[49]!.time + DAY, 300)];
    const resync = feed.resync!;
    resync();
    await chart.setSymbol('OTHER'); // new load generation before the tail landed
    await settle();
    expect(chart.store.length).toBe(52); // loaded by the new symbol's own getBars
    expect(feed.subscribes).toHaveLength(2); // initial + the reload, none from the stale resync
  });

  it('replaces in place (no reload) when the fetched tail starts before the loaded bars', async () => {
    const { chart, feed, recent } = await load(50);
    // A long outage: the capped tail reaches back past our first loaded bar.
    feed.recent = makeBars(70, recent[0]!.time - 10 * DAY);
    const changes: SeriesChange[] = [];
    chart.on('seriesChange', (c) => changes.push(c));
    feed.requests.length = 0;
    feed.resync?.();
    await settle();
    await settle();

    expect(feed.requests).toHaveLength(1); // the fresh tail only, no reload
    expect(feed.requests[0]).toMatchObject({ fresh: true });
    expect(chart.store.length).toBe(70);
    expect(chart.store.time[0]).toBe(feed.recent[0]!.time);
    expect(chart.timeScale.baseIndex).toBe(chart.store.length - 1);
    expect(changes.map((c) => c.kind)).toEqual(['reset']);
    expect(feed.subscribes).toHaveLength(2);
  });

  it('reloads when the fetched tail does not reach the loaded bars', async () => {
    const { chart, feed, recent } = await load(50);
    // The tail starts after our last bar: bars in between are missing.
    feed.recent = [...recent, ...makeBars(2, recent[49]!.time + 5 * DAY, 300)];
    const gapTail = feed.recent.slice(-2);
    const getBars = feed.getBars.bind(feed);
    feed.getBars = async (req) =>
      req.fresh ? { bars: columns(gapTail), hasMore: true } : getBars(req);
    feed.resync?.();
    await settle();
    await settle();
    expect(chart.store.length).toBe(52); // full reload (non-fresh request) picked up everything
    expect(feed.subscribes).toHaveLength(2); // subscribed again by the reload
  });
});

describe('brick views keep the time scale on the last brick', () => {
  it('baseIndex follows bricks that a live tick retracts and rebuilds', async () => {
    const { chart, feed, recent } = await load(50);
    chart.setChartStyle({ renko: { boxSizeMode: 'fixed', boxSize: 1 } });
    chart.setChartType('renko');
    const last = recent[49]!;
    const t = last.time + DAY;
    const tick = (close: number) =>
      feed.tick({ time: t, open: close, high: close, low: close, close, volume: 1 });
    for (let cycle = 0; cycle < 4; cycle++) {
      const n0 = chart.store.length;
      tick(last.close + 6); // bricks appear
      const n1 = chart.store.length;
      expect(n1).toBeGreaterThan(n0);
      expect(chart.timeScale.baseIndex).toBe(n1 - 1);
      tick(last.close); // ...and are given back within the same bar
      expect(chart.store.length).toBeLessThan(n1);
      expect(chart.timeScale.baseIndex).toBe(chart.store.length - 1);
      expect(chart.timeScale.visibleRange().to).toBeLessThanOrEqual(chart.store.length - 1);
    }
  });
});

describe('brick resets keep unchanged study data', () => {
  it('keeps values of the unchanged leading bricks drawn across a live reset', async () => {
    const { chart, feed, changes, recent } = await load(50);
    chart.setChartStyle({ renko: { boxSizeMode: 'fixed', boxSize: 1 } });
    chart.setChartType('renko');
    chart.addStudy(studySpec('ma', { paneId: 'main' }));
    const last = recent[49]!;
    const t = last.time + DAY;
    // A new raw bar that builds several bricks...
    let close = last.close + 6;
    feed.tick({ time: t, open: close, high: close, low: close, close, volume: 1 });
    const n = chart.store.length;
    const values = { v: Float64Array.from({ length: n }, (_, i) => i) };
    chart.setStudyData('ma', { revision: chart.seriesRevision, length: n, values, colors: {} });
    const before = { time: chart.store.time.slice(0, n), close: chart.store.close.slice(0, n) };
    changes.length = 0;
    // ...then gives them back within the same bar: bricks disappear -> reset.
    close = last.close;
    feed.tick({ time: t, open: close, high: close, low: close, close, volume: 1 });
    expect(changes.map((c) => c.kind)).toEqual(['reset']);
    let keep = 0;
    while (
      keep < Math.min(n, chart.store.length) &&
      chart.store.time[keep] === before.time[keep] &&
      chart.store.close[keep] === before.close[keep]
    )
      keep++;
    expect(keep).toBeGreaterThan(0);
    // Values before the first changed brick still show; the rest waits for a recompute.
    expect(chart.getStudyValues('ma', keep - 1)[0]!.value).toBe(keep - 1);
    expect(chart.getStudyValues('ma', keep)[0]!.value).toBeNaN();
  });
});

describe('Chart studies', () => {
  it('adds studies to new panes and removes empty panes', async () => {
    const { chart } = await load(20);
    const removed: string[] = [];
    chart.on('paneRemoved', (e) => removed.push(e.paneId));
    expect(chart.addStudy(studySpec('ma', { paneId: 'main' }))).toBe('main');
    const paneId = chart.addStudy(studySpec('rsi', { newPane: { id: 'rsi-pane', ratio: 1 } }));
    expect(paneId).toBe('rsi-pane');
    expect(chart.panes.map((p) => p.id)).toEqual(['main', 'rsi-pane']);
    expect(chart.addStudy(studySpec('rsi-ma', { paneId: 'rsi-pane' }))).toBe('rsi-pane');
    expect(() => chart.addStudy(studySpec('ma', { paneId: 'main' }))).toThrow();
    expect(() => chart.addStudy(studySpec('x', { paneId: 'nope' }))).toThrow();
    expect(() => chart.addStudy(studySpec('volume', { paneId: 'main' }))).toThrow();
    expect(chart.getStudies().map((s) => [s.id, s.paneId])).toEqual([
      ['ma', 'main'],
      ['rsi', 'rsi-pane'],
      ['rsi-ma', 'rsi-pane'],
    ]);

    chart.removeStudy('rsi');
    expect(removed).toEqual([]);
    expect(chart.moveStudy('rsi-ma', { paneId: 'main' })).toBe('main');
    expect(removed).toEqual(['rsi-pane']);
    expect(chart.panes.map((p) => p.id)).toEqual(['main']);
    chart.removeStudy('ma');
    chart.removeStudy('unknown');
    expect(chart.panes.map((p) => p.id)).toEqual(['main']);
  });

  it('emits paneRemoved once with the dropped studies when a pane is removed', async () => {
    const { chart } = await load(20);
    const events: { paneId: string; studyIds: string[] }[] = [];
    chart.on('paneRemoved', (e) => events.push(e));
    chart.addStudy(studySpec('rsi', { newPane: { id: 'p2' } }));
    chart.addStudy(studySpec('rsi-ma', { paneId: 'p2' }));
    chart.removePane('p2');
    expect(events).toEqual([{ paneId: 'p2', studyIds: ['rsi', 'rsi-ma'] }]);
    expect(chart.getStudies()).toEqual([]);
    // A pane without studies is removed silently; removing a study's last pane emits once.
    chart.addPane(1, 'empty');
    chart.removePane('empty');
    chart.addStudy(studySpec('a', { newPane: { id: 'p3' } }));
    chart.removeStudy('a');
    expect(events.slice(1)).toEqual([{ paneId: 'p3', studyIds: [] }]);
  });

  it('reuses an existing pane for newPane targets with its id', async () => {
    const { chart } = await load(20);
    const removed: string[] = [];
    chart.on('paneRemoved', (e) => removed.push(e.paneId));
    chart.addStudy(studySpec('rsi', { newPane: { id: 'pane-rsi' } }));
    chart.addStudy(studySpec('rsi-ma', { paneId: 'pane-rsi' }));
    // Own placement for a study already alone in its own pane: no-op.
    expect(chart.moveStudy('rsi', { newPane: { id: 'pane-rsi' } })).toBe('pane-rsi');
    chart.removeStudy('rsi-ma');
    expect(chart.moveStudy('rsi', { newPane: { id: 'pane-rsi' } })).toBe('pane-rsi');
    expect(removed).toEqual([]);
    expect(chart.panes.map((p) => p.id)).toEqual(['main', 'pane-rsi']);
    // Remove the source while a dependent lives in its pane, then undo (re-add).
    chart.addStudy(studySpec('rsi-ma', { paneId: 'pane-rsi' }));
    chart.removeStudy('rsi');
    expect(chart.addStudy(studySpec('rsi', { newPane: { id: 'pane-rsi' } }))).toBe('pane-rsi');
    expect(chart.panes.map((p) => p.id)).toEqual(['main', 'pane-rsi']);
    expect(chart.panes[1]!.series.map((s) => s.id)).toEqual(['rsi-ma', 'rsi']);
  });

  it('prefers lines and bars of every series over study fill interiors', async () => {
    const { chart } = await load(20);
    chart.addStudy(studySpec('bb', { paneId: 'main' }));
    const pane = chart.panes[0]!;
    chart['width'] = 800;
    chart['height'] = 600;
    pane.top = 0;
    pane.height = 500;
    const main = pane.series.find((s) => s.id === 'main')!;
    const study = pane.series.find((s) => s.id === 'bb')!;
    const onCandle = vi.spyOn(main, 'hitTest').mockReturnValue(true);
    const layers: string[] = [];
    vi.spyOn(study as never as { hitTestPx: () => string | null }, 'hitTestPx').mockImplementation(
      ((_x: number, _y: number, layer: string) => {
        layers.push(layer);
        return layer === 'fills' ? 'fill' : null;
      }) as never,
    );
    // The study is drawn above the candles, but a candle beats its fill.
    expect(chart.hitTest(100, 100)).toMatchObject({ seriesId: 'main', outputId: null });
    expect(chart.hitTest(100, 100)).not.toHaveProperty('fill');
    expect(chart.describePoint(100, 100).seriesId).toBe('main');
    onCandle.mockReturnValue(false);
    expect(chart.hitTest(100, 100)).toMatchObject({ seriesId: 'bb', outputId: 'fill', fill: true });
    expect(layers).toContain('marks');
  });

  it('hits own-scale volume columns only where no candle or drawing is', async () => {
    const { chart } = await load(20);
    const spec = studySpec('vol', { paneId: 'main' });
    spec.priceScale = 'none';
    spec.format = 'volume';
    spec.outputs = [{ ...(spec.outputs[0] as StudyPlotMeta), id: 'volume', kind: 'columns' }];
    chart.addStudy(spec);
    // A line study on the price scale, above the volume in hit order.
    chart.addStudy(studySpec('sma', { paneId: 'main' }));
    chart.setStudyData('vol', {
      revision: chart.seriesRevision,
      length: 20,
      values: { volume: new Float64Array(20).fill(1000) },
      colors: {},
    });
    const pane = chart.panes[0]!;
    chart['width'] = 800;
    chart['height'] = 600;
    pane.top = 0;
    pane.height = 500;
    const ts = chart.timeScale;
    ts.width = 700;
    ts.barSpacing = 10;
    ts.rightOffset = 0;
    ts.baseIndex = 19;
    const noop = () => undefined;
    const ctx = { fillRect: noop, save: noop, restore: noop, beginPath: noop, fill: noop };
    const vol = pane.series.find((s) => s.id === 'vol')!;
    vol.draw({
      ctx: ctx as unknown as CanvasRenderingContext2D,
      dpr: 1,
      width: 700,
      height: 500,
      timeScale: ts,
      priceScale: pane.priceScale,
      theme: chart.theme,
      from: 0,
      to: 19,
    });
    const main = pane.series.find((s) => s.id === 'main')!;
    const onCandle = vi.spyOn(main, 'hitTest').mockReturnValue(true);
    const x = ts.indexToX(15);
    // Candles are drawn above the volume overlay: they win where both are.
    expect(chart.hitTest(x, 495)).toMatchObject({ seriesId: 'main' });
    onCandle.mockReturnValue(false);
    expect(chart.hitTest(x, 495)).toMatchObject({ seriesId: 'vol', outputId: 'volume' });
    expect(chart.hitTest(x, 495)).not.toHaveProperty('fill');
    // Above the bottom 20% (own scale) there is no column.
    expect(chart.hitTest(x, 200)).toMatchObject({ seriesId: null });
    // A line study on the price scale wins over the columns.
    const sma = pane.series.find((s) => s.id === 'sma')!;
    vi.spyOn(sma as never as { hitTestPx: () => string | null }, 'hitTestPx').mockReturnValue(
      'v' as never,
    );
    expect(chart.hitTest(x, 495)).toMatchObject({ seriesId: 'sma' });
  });

  it('keeps a volume pane that holds studies when volume moves back to overlay', async () => {
    const { chart } = await load(20);
    chart.setVolumeMode('pane');
    chart.addStudy(studySpec('vma', { paneId: 'volume' }));
    chart.setVolumeMode('overlay');
    expect(chart.panes.map((p) => p.id)).toEqual(['main', 'volume']);
    chart.setVolumeMode('pane');
    expect(chart.panes.filter((p) => p.id === 'volume')).toHaveLength(1);
    expect(chart.panes[1]!.series.map((s) => s.id)).toEqual(['volume-pane', 'vma']);
  });

  it('drops stale data and serves legend values for the current revision', async () => {
    const { chart } = await load(5);
    chart.addStudy(studySpec('ma', { paneId: 'main' }));
    const values = { v: Float64Array.from([1, 2, 3, 4, 5]) };
    chart.setStudyData('ma', { revision: 0, length: 5, values, colors: {} });
    expect(chart.getStudyValues('ma', 4)[0]!.value).toBeNaN();
    chart.setStudyData('ma', { revision: chart.seriesRevision, length: 5, values, colors: {} });
    expect(chart.getStudyValues('ma', 4)[0]).toMatchObject({ value: 5, text: '5.00' });
    chart.updateStudyData('ma', {
      revision: chart.seriesRevision,
      from: 4,
      length: 6,
      values: { v: Float64Array.from([50, 60]) },
      colors: {},
    });
    expect(chart.getStudyValues('ma', 5)[0]!.value).toBe(60);
    chart.setChartType('heikinAshi'); // reset -> stored values are stale
    expect(chart.getStudyValues('ma', 4)[0]!.value).toBeNaN();
    expect(chart.getStudyValues('unknown', 0)).toEqual([]);
  });

  it('never overwrites the app legend slot', async () => {
    const { chart } = await load(5);
    chart.addStudy(studySpec('rsi', { newPane: { id: 'p2' } }));
    const slot = chart.getLegendSlot('p2') as unknown as FakeEl;
    expect(slot).not.toBeNull();
    expect(chart.getLegendSlot('missing')).toBeNull();
    slot.innerHTML = '<div>app</div>';
    const mainSlot = chart.getLegendSlot('main') as unknown as FakeEl;
    mainSlot.innerHTML = '<div>main app</div>';
    chart['updateLegends']();
    expect(slot.innerHTML).toBe('<div>app</div>');
    expect(mainSlot.innerHTML).toBe('<div>main app</div>');
    expect((chart.panes[0]!.legendInfo as unknown as FakeEl).innerHTML).toContain('TEST');
    // Study series are not listed in the engine's own pane legend.
    expect((chart.panes[1]!.legendInfo as unknown as FakeEl).innerHTML).toBe('');
  });

  it('has a compare legend slot between the info line and the study slot', async () => {
    const { chart } = await load(5);
    const pane = chart.panes[0]!;
    const cmp = chart.getLegendSlot('main', 'compare') as unknown as FakeEl;
    expect(cmp).not.toBeNull();
    expect(chart.getLegendSlot('main', 'studies')).toBe(chart.getLegendSlot('main'));
    expect(chart.getLegendSlot('missing', 'compare')).toBeNull();
    const kids = (pane.legendEl as unknown as FakeEl).children;
    expect(kids).toEqual([pane.legendHeader, pane.legendInfo, cmp, pane.legendSlot]);
    cmp.innerHTML = '<div>cmp</div>';
    chart['updateLegends']();
    expect(cmp.innerHTML).toBe('<div>cmp</div>');
  });

  it('fits the price series only with priceOnly, still counting compare overlays', async () => {
    const { chart } = await load(20);
    chart.addStudy(studySpec('far', { paneId: 'main' }));
    chart.addStudy({ ...studySpec('cmp', { paneId: 'main' }), compare: true });
    chart.addStudy(studySpec('rsi', { newPane: { id: 'p2' } }));
    const [main, sub] = chart.panes;
    const fitted = (pane = main!) => chart['autoScaleSeries'](pane).map((s) => s.id);
    const all = main!.series.map((s) => s.id);
    expect(all).toEqual(expect.arrayContaining(['far', 'cmp']));
    expect(fitted()).toEqual(all);
    chart.setPriceOnly('main', true);
    expect(fitted()).toEqual(all.filter((id) => id !== 'far'));
    // Indicator panes always fit their own studies.
    chart.setPriceOnly('p2', true);
    expect(fitted(sub)).toEqual(['rsi']);
    // Kept by a scale mode change and a view reset.
    chart.setPriceScaleMode('main', 'log');
    chart.resetView();
    expect(main!.priceScale.priceOnly).toBe(true);
  });

  it('saves priceOnly and reads states without it as off', async () => {
    const { chart } = await load(5);
    chart.setPriceOnly('main', true);
    const state = chart.getState();
    expect(state.panes[0]!.priceScale.priceOnly).toBe(true);
    const old = structuredClone(state);
    delete old.panes[0]!.priceScale.priceOnly;
    await chart.setState(old);
    expect(chart.panes[0]!.priceScale.priceOnly).toBe(false);
    await chart.setState(state);
    expect(chart.panes[0]!.priceScale.priceOnly).toBe(true);
  });

  it('has an app header slot above the info line that legend updates leave alone', async () => {
    const { chart } = await load(5);
    const header = chart.getLegendSlot('main', 'header') as unknown as FakeEl;
    expect(header).toBe(chart.panes[0]!.legendHeader);
    expect(chart.getLegendSlot('missing', 'header')).toBeNull();
    header.innerHTML = '<div>card</div>';
    chart['updateLegends']();
    expect(header.innerHTML).toBe('<div>card</div>');
  });

  it('rescales same-% overlays to the main series and labels them by pane mode', async () => {
    const { chart, recent } = await load(20);
    const spec = studySpec('cmp-a', { paneId: 'main' });
    spec.compare = true;
    chart.addStudy(spec);
    const doubled = Float64Array.from(recent, (b) => b.close * 2);
    chart.setStudyData('cmp-a', {
      revision: chart.seriesRevision,
      length: 20,
      values: { v: doubled },
      colors: {},
    });
    expect(chart.compareReference(3)).toBe(recent[3]!.close);
    const pane = chart.panes[0]!;
    const ser = pane.series.find((s) => s.id === 'cmp-a')! as unknown as {
      priceRange(f: number, t: number): { min: number; max: number } | null;
      valuesAt(i: number): number[];
      lastValues(): { price: number; raw: number }[];
    };
    const r = ser.priceRange(0, 19)!;
    expect(r.min).toBeCloseTo(Math.min(...recent.map((b) => b.close)), 9);
    expect(ser.valuesAt(7)[0]).toBeCloseTo(recent[7]!.close, 9);
    // Legend stays raw.
    expect(chart.getStudyValues('cmp-a', 7)[0]!.value).toBe(doubled[7]);
    const [lv] = ser.lastValues();
    const label = (l: unknown) => chart['studyLabelText'](pane, ser as never, l as never);
    pane.priceScale.mode = 'linear';
    expect(label(lv)).toBe(doubled[19]!.toFixed(2));
    pane.priceScale.mode = 'percent';
    pane.priceScale.base = lv!.price / 1.1;
    expect(label(lv)).toBe('10.00%');
    // Own-scale labels (with y) are always raw.
    expect(label({ ...lv, y: 5 })).toBe(doubled[19]!.toFixed(2));
  });

  it("hit-tests 'own' studies with normal priority and 'none' studies behind", async () => {
    const { chart } = await load(20);
    const own = studySpec('own', { paneId: 'main' });
    own.priceScale = 'own';
    chart.addStudy(own);
    const none = studySpec('bg', { paneId: 'main' });
    none.priceScale = 'none';
    chart.addStudy(none);
    const pane = chart.panes[0]!;
    chart['width'] = 800;
    chart['height'] = 600;
    pane.top = 0;
    pane.height = 500;
    const spy = (id: string, out: string | null) =>
      vi
        .spyOn(
          pane.series.find((s) => s.id === id)! as never as { hitTestPx: () => string | null },
          'hitTestPx',
        )
        .mockImplementation(((_x: number, _y: number, layer: string) =>
          layer === 'marks' ? out : null) as never);
    const main = pane.series.find((s) => s.id === 'main')!;
    const onCandle = vi.spyOn(main, 'hitTest').mockReturnValue(true);
    spy('bg', 'v');
    const ownSpy = spy('own', 'v');
    // 'own' is above the candles (added later, not behind).
    expect(chart.hitTest(100, 100)).toMatchObject({ seriesId: 'own' });
    ownSpy.mockImplementation((() => null) as never);
    // Candles beat the background study.
    expect(chart.hitTest(100, 100)).toMatchObject({ seriesId: 'main' });
    onCandle.mockReturnValue(false);
    expect(chart.hitTest(100, 100)).toMatchObject({ seriesId: 'bg' });
  });

  it('clears studies on setState so the app can re-add them', async () => {
    const { chart } = await load(5);
    chart.addStudy(studySpec('rsi', { newPane: { id: 'p2', ratio: 2 } }));
    const state = chart.getState();
    const cleared: { ids: string[]; panes: string[] }[] = [];
    const removed: string[] = [];
    chart.on('paneRemoved', (e) => removed.push(e.paneId));
    chart.on('studiesCleared', (e) =>
      cleared.push({ ids: e.ids, panes: chart.panes.map((p) => p.id) }),
    );
    await chart.setState(state);
    expect(chart.getStudies()).toEqual([]);
    // Emitted once the saved panes exist again, so re-adding can target them.
    expect(cleared).toEqual([{ ids: ['rsi'], panes: ['main', 'p2'] }]);
    expect(removed).toEqual([]);
    expect(chart.panes.map((p) => [p.id, p.ratio])).toEqual([
      ['main', 3],
      ['p2', 2],
    ]);
    expect(chart.addStudy(studySpec('rsi', { paneId: 'p2' }))).toBe('p2');
  });
});

describe('cone studies', () => {
  const coneSpec = (): StudySpec => ({
    ...studySpec('oem', { paneId: 'main' }),
    outputs: [
      {
        type: 'cone',
        id: 'cone',
        title: 'Expected move',
        visible: true,
        colors: ['#2962FF', '#F23645'],
        lineWidth: 1,
        showMarkers: true,
        showFill: true,
      },
    ],
  });

  it('maps times past the last bar to the slot of the bar containing them, NaN on bricks', async () => {
    // Weekday bars stamped at midnight UTC (Wed 2023-11-15 .. Thu 2023-11-30).
    const weekdays = makeBars(30, START).filter((b) => {
      const wd = Math.floor(b.time / DAY + 4) % 7; // 0 = Sunday
      return wd !== 0 && wd !== 6;
    });
    const bars = weekdays.slice(0, 12);
    const { chart, recent } = await load(0, [], bars);
    const n = chart.store.length;
    expect(n).toBe(12);
    const last = recent[n - 1]!.time; // Thursday midnight
    expect(chart.logicalOfTime(last)).toBe(n - 1);
    // An expiry at 21:00 UTC lies in its own day's bar: Friday is the next slot (not Monday's)...
    expect(chart.logicalOfTime(last + 1 * DAY + 21 * 3600)).toBe(n);
    // ...the following Monday and Tuesday follow it.
    expect(chart.logicalOfTime(last + 4 * DAY + 21 * 3600)).toBe(n + 1);
    expect(chart.logicalOfTime(last + 5 * DAY + 21 * 3600)).toBe(n + 2);
    // The last bar's own day is the last bar (the cone drops it: no point right of the origin).
    expect(chart.logicalOfTime(last + 21 * 3600)).toBe(n - 1);
    expect(chart.logicalOfTime(NaN)).toBeNaN();
    chart.setChartStyle({ renko: { boxSizeMode: 'fixed', boxSize: 1 } });
    chart.setChartType('renko');
    expect(chart.logicalOfTime(last + 2 * DAY)).toBeNaN();
  });

  it('maps times to whole weekly slots', async () => {
    const { chart, recent } = await load(50);
    await chart.setInterval('1w');
    const n = chart.store.length;
    const last = recent[recent.length - 1]!.time;
    const l = (t: number) => chart.logicalOfTime(t);
    expect(l(last)).toBe(n - 1);
    // Within the last bar's week: still that bar. A Friday of the next week: the next slot.
    expect(l(last + 4 * DAY + 21 * 3600)).toBe(n - 1);
    expect(l(last + 7 * DAY + 4 * DAY + 21 * 3600)).toBe(n);
    expect(l(last + 14 * DAY + 21 * 3600)).toBe(n + 1);
  });

  it('stores cones with the study data and shows the last point in the legend', async () => {
    const { chart, recent } = await load(50);
    chart.addStudy(coneSpec());
    const t = recent[49]!.time + 10 * DAY;
    const cone = {
      spot: 100,
      t: Float64Array.of(t),
      upper: Float64Array.of(112.5),
      lower: Float64Array.of(88),
    };
    const rev = chart.seriesRevision;
    chart.setStudyData('oem', {
      revision: rev,
      length: 50,
      values: {},
      colors: {},
      cones: { cone },
    });
    expect(chart.getStudyValues('oem', 0).map((v) => v.text)).toEqual(['112.50', '88.00']);
    // A live tick patch without cones keeps them; one with cones replaces them.
    chart.updateStudyData('oem', { revision: rev, from: 49, length: 50, values: {}, colors: {} });
    expect(chart.getStudyValues('oem', 49).map((v) => v.text)).toEqual(['112.50', '88.00']);
    chart.updateStudyData('oem', {
      revision: rev,
      from: 49,
      length: 50,
      values: {},
      colors: {},
      cones: { cone: { ...cone, upper: Float64Array.of(120) } },
    });
    expect(chart.getStudyValues('oem', 49)[0]!.text).toBe('120.00');
  });
});

describe('legend options', () => {
  const info = {
    symbol: 'TEST',
    name: 'Test Corp',
    exchange: 'XTST',
    exchangeName: 'Test Exchange',
    type: null,
    currency: null,
    timezone: null,
    session: null,
    priceHint: 2,
    minTick: 0.01,
  };
  const text = (chart: Chart) => (chart.panes[0]!.legendInfo as unknown as FakeEl).innerHTML;

  it('shows ticker, interval, exchange, OHLC and change by default', async () => {
    const { chart } = await load(5);
    chart.symbolInfo = info;
    chart['updateLegends']();
    const html = text(chart);
    expect(html).toContain('TEST · ');
    expect(html).toContain('Test Exchange');
    expect(html).toContain('>O<');
    expect(html).toContain('%');
    expect(html).not.toContain('Test Corp');
  });

  it('honours title mode, exchange, OHLC and bar change', async () => {
    const { chart } = await load(5);
    chart.symbolInfo = info;
    chart.setLegendOptions({ title: 'description', exchange: false });
    expect(text(chart)).toContain('Test Corp');
    expect(text(chart)).not.toContain('Test Exchange');
    chart.setLegendOptions({ title: 'both', ohlc: false, barChange: false });
    expect(text(chart)).toContain('TEST · Test Corp');
    expect(text(chart)).not.toContain('>O<');
    expect(text(chart)).not.toContain('%');
  });

  it('draws a backdrop only when asked', async () => {
    const { chart } = await load(5);
    const style = (chart.panes[0]!.legendEl as unknown as FakeEl).style;
    expect(style.background || '').toBe('');
    chart.setLegendOptions({ background: true });
    expect(style.background).toContain('--io-bg');
    chart.setLegendOptions({ background: false });
    expect(style.background || '').toBe('');
  });

  it('keeps unset fields when applying a partial update', async () => {
    const { chart } = await load(5);
    chart.setLegendOptions({ ohlc: false });
    chart.setLegendOptions({ volume: false });
    expect(chart['options'].legend).toMatchObject({ ohlc: false, volume: false, barChange: true });
  });
});
