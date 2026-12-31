// Depth layer and footprint data on the chart (DOM harness of chart-studies.test.ts).
import { beforeAll, describe, expect, it, vi } from 'vitest';
import type { Chart } from './chart';
import type { StudySpec } from './studies/types';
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
  insertBefore(): void {}
  /** fillRect calls since the last reset, per canvas. */
  fills = 0;
  getContext(): object {
    const noop = () => undefined;
    return new Proxy(
      { fillRect: () => this.fills++, measureText: () => ({ width: 40 }) } as Record<
        string,
        unknown
      >,
      {
        get: (t, k: string) => (k in t ? t[k] : noop),
        set: () => true,
      },
    );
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
  vi.stubGlobal('requestAnimationFrame', (fn: () => void) => frames.push(fn));
  vi.stubGlobal('window', { devicePixelRatio: 1 });
  vi.stubGlobal('cancelAnimationFrame', () => undefined);
});

const DAY = 86_400;
const frames: (() => void)[] = [];
const runFrames = () => {
  while (frames.length) frames.shift()!();
};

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

async function make(): Promise<Chart> {
  const { createChart } = await import('./chart');
  const chart = createChart(
    new FakeEl() as unknown as HTMLElement,
    new FakeFeed(makeBars(50, 1_700_006_400)),
  );
  await chart.setSymbolAndInterval('BTC-USD', '1D');
  runFrames();
  return chart;
}

const depth = () => ({
  step: 1,
  levels: [
    { price: 99, size: 5, side: 'bid' as const, full: true },
    { price: 101, size: 3, side: 'ask' as const, full: false },
  ],
});

/** Canvases of the main pane in document order: grid, depth, candles, overlay. */
const canvases = (chart: Chart) =>
  (chart.visiblePanes()[0]!.el as unknown as FakeEl).children.slice(0, 4);

const reset = (chart: Chart) => canvases(chart).forEach((c) => (c.fills = 0));

const footprintSpec: StudySpec = {
  id: 'fp',
  title: 'Footprint',
  target: { paneId: 'main' },
  outputs: [
    {
      type: 'footprint',
      id: 'fp',
      title: 'Footprint',
      visible: true,
      display: 'bidAsk',
      imbalance: 3,
      colors: ['#0f0', '#f00', '#ff0', ''],
    },
  ],
  format: 'inherit',
  precision: null,
  scaleRange: null,
  priceScale: 'pane',
  visible: true,
};

describe('chart.setDepth', () => {
  it('redraws only the depth layer and leaves the state and autoscale alone', async () => {
    const chart = await make();
    const state = chart.getState();
    const ps = chart.visiblePanes()[0]!.priceScale;
    const range = [ps.min, ps.max];
    reset(chart);
    chart.setDepth(depth());
    runFrames();
    expect(canvases(chart).map((c) => c.fills)).toEqual([0, 2, 0, 0]);
    expect(chart.getRenderStats().layersDrawn).toBe(1);
    expect([ps.min, ps.max]).toEqual(range);
    expect(chart.getState()).toEqual(state);
  });

  it('is redrawn with the main layer and cleared by null', async () => {
    const chart = await make();
    chart.setDepth(depth());
    runFrames();
    reset(chart);
    chart.setInvertScale('main', true);
    runFrames();
    expect(canvases(chart)[1]!.fills).toBe(2);
    reset(chart);
    chart.setDepth(null);
    runFrames();
    expect(canvases(chart)[1]!.fills).toBe(0);
  });

  it('is cleared when the symbol changes, not when the interval does', async () => {
    const chart = await make();
    chart.setDepth(depth());
    await chart.setInterval('1W');
    runFrames();
    reset(chart);
    chart.setInvertScale('main', true);
    runFrames();
    expect(canvases(chart)[1]!.fills).toBe(2);
    await chart.setSymbol('ETH-USD');
    reset(chart);
    chart.setInvertScale('main', false);
    runFrames();
    expect(canvases(chart)[1]!.fills).toBe(0);
  });
});

describe('chart.setFootprint', () => {
  const data = () => ({ step: 1, bars: new Map([[1_700_006_400, [[100, 1, 2] as const]]]) });

  it('redraws the candles only when a footprint study is shown', async () => {
    const chart = await make();
    chart.setFootprint(data());
    expect(frames).toHaveLength(0);
    chart.addStudy(footprintSpec);
    runFrames();
    chart.setFootprint(data());
    expect(frames).toHaveLength(1);
    runFrames();
    expect(chart.getState()).not.toHaveProperty('footprint');
  });

  it('is withheld on brick charts and dropped on symbol or interval changes', async () => {
    const chart = await make();
    const d = data();
    chart.setFootprint(d);
    expect(chart.footprint).toBe(d);
    chart.setChartType('renko');
    expect(chart.footprint).toBeNull();
    chart.setChartType('candles');
    expect(chart.footprint).toBe(d);
    await chart.reload();
    expect(chart.footprint).toBe(d);
    await chart.setInterval('1W');
    expect(chart.footprint).toBeNull();
    chart.setFootprint(d);
    await chart.setSymbol('ETH-USD');
    expect(chart.footprint).toBeNull();
  });
});
