import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { Chart } from './chart';
import type {
  Bar,
  BarListener,
  DataFeed,
  GetBarsRequest,
  GetBarsResult,
  SymbolInfo,
} from './types';

// ---------------------------------------------------------------------------
// Just enough DOM to render frames into no-op 2D contexts.

/** A 2D context whose methods do nothing (measureText reports a fixed width). */
function fakeContext(): object {
  const props: Record<string | symbol, unknown> = {};
  return new Proxy(props, {
    get(target, key) {
      if (key in target) return target[key];
      if (key === 'measureText') return () => ({ width: 10 });
      return () => undefined;
    },
    set(target, key, value) {
      target[key] = value;
      return true;
    },
  });
}

class FakeEl {
  className = '';
  id = '';
  innerHTML = '';
  textContent = '';
  tabIndex = 0;
  width = 0;
  height = 0;
  style: Record<string, unknown> = { setProperty: () => undefined };
  dataset: Record<string, string> = {};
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
  setAttribute(): void {}
  getContext(): object {
    return fakeContext();
  }
  getBoundingClientRect() {
    return { left: 0, top: 0, width: 800, height: 600 };
  }
}

let frames: (() => void)[] = [];
const runFrames = () => {
  const run = frames;
  frames = [];
  for (const fn of run) fn();
};

beforeAll(() => {
  vi.stubGlobal('document', {
    createElement: () => new FakeEl(),
    getElementById: () => null,
    head: new FakeEl(),
  });
  vi.stubGlobal('window', { devicePixelRatio: 1 });
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe(): void {}
      disconnect(): void {}
    },
  );
  vi.stubGlobal('requestAnimationFrame', (fn: () => void) => {
    frames.push(fn);
    return frames.length;
  });
  vi.stubGlobal('cancelAnimationFrame', () => undefined);
});

const DAY = 86_400;
const START = 1_700_006_400;

function columns(n: number) {
  const time = new Float64Array(n);
  const close = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    time[i] = START + i * DAY;
    close[i] = 100 + Math.sin(i);
  }
  return {
    time,
    open: close.slice(),
    high: close.map((c) => c + 1),
    low: close.map((c) => c - 1),
    close,
    volume: new Float64Array(n).fill(1000),
  };
}

const feed: DataFeed = {
  resolveSymbol: async (symbol): Promise<SymbolInfo> => ({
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
  }),
  searchSymbols: async () => [],
  getBars: async (): Promise<GetBarsResult> => ({ bars: columns(300), hasMore: false }),
  subscribe: (_req: unknown, _last: Bar | null, _fn: BarListener) => () => undefined,
};

const charts: Chart[] = [];
afterEach(() => {
  for (const c of charts.splice(0)) c.destroy();
  frames = [];
});

describe('render stats', () => {
  it('reports frame timing, layers and visible bars', async () => {
    const { Chart } = await import('./chart');
    const chart = new Chart(new FakeEl() as unknown as HTMLElement, feed);
    charts.push(chart);
    expect(chart.getRenderStats()).toEqual({
      frames: 0,
      lastFrameMs: 0,
      avgFrameMs: 0,
      layersDrawn: 0,
      barsDrawn: 0,
    });
    await chart.setSymbol('TEST');
    runFrames();
    const full = chart.getRenderStats();
    expect(full.frames).toBeGreaterThanOrEqual(1);
    expect(full.lastFrameMs).toBeGreaterThanOrEqual(0);
    expect(full.avgFrameMs).toBeGreaterThanOrEqual(0);
    // One visible pane: 3 main + 2 overlay layers, plus the time axis (main and overlay).
    expect(full.layersDrawn).toBe(7);
    expect(full.barsDrawn).toBeGreaterThan(0);
    expect(full.barsDrawn).toBeLessThanOrEqual(300);
    // A crosshair-only frame redraws the overlays and no bars.
    chart.invalidate(1);
    runFrames();
    const overlay = chart.getRenderStats();
    expect(overlay.frames).toBe(full.frames + 1);
    expect(overlay.layersDrawn).toBe(3);
    expect(overlay.barsDrawn).toBe(0);
  });

  it('records performance measures only while profiling', async () => {
    const { Chart } = await import('./chart');
    const chart = new Chart(new FakeEl() as unknown as HTMLElement, feed);
    charts.push(chart);
    await chart.setSymbol('TEST');
    performance.clearMeasures('tickerglass:render');
    runFrames();
    expect(performance.getEntriesByName('tickerglass:render')).toHaveLength(0);
    chart.setProfiling(true);
    chart.invalidate(1);
    runFrames();
    expect(performance.getEntriesByName('tickerglass:render')).toHaveLength(1);
    performance.clearMeasures('tickerglass:render');
  });
});

describe('destroy', () => {
  it('does not subscribe to live bars when a load finishes after destroy', async () => {
    const { Chart } = await import('./chart');
    let release: () => void = () => undefined;
    const gate = new Promise<void>((r) => (release = r));
    let subscribed = 0;
    const slow: DataFeed = {
      ...feed,
      getBars: async () => {
        await gate;
        return { bars: columns(50), hasMore: false };
      },
      subscribe: () => {
        subscribed++;
        return () => undefined;
      },
    };
    const chart = new Chart(new FakeEl() as unknown as HTMLElement, slow);
    const loading = chart.setSymbol('TEST');
    await Promise.resolve();
    chart.destroy();
    release();
    await loading;
    expect(subscribed).toBe(0);
    expect(chart.store.length).toBe(0);
  });
});

describe('history paging during a load', () => {
  type Paging = { loadMore(): Promise<number> };

  /** A feed whose matching requests wait until released. */
  function gated(hold: (req: GetBarsRequest) => boolean) {
    const requests: GetBarsRequest[] = [];
    const held: (() => void)[] = [];
    const resyncs: (() => void)[] = [];
    const feedFor: DataFeed = {
      ...feed,
      getBars: async (req) => {
        requests.push(req);
        if (hold(req)) await new Promise<void>((r) => held.push(r));
        return { bars: columns(req.to === undefined ? 50 : 0), hasMore: true };
      },
      subscribe: (_req, _last, _onBar, onResync) => {
        if (onResync) resyncs.push(onResync);
        return () => undefined;
      },
    };
    return { feed: feedFor, requests, held, resyncs };
  }

  async function open(source: DataFeed) {
    const { Chart } = await import('./chart');
    const chart = new Chart(new FakeEl() as unknown as HTMLElement, source);
    charts.push(chart);
    await chart.setSymbol('AAA');
    return chart;
  }

  const settle = () => new Promise((r) => setTimeout(r, 0));

  it('does not page while a symbol load is pending', async () => {
    const g = gated((req) => req.symbol === 'BBB');
    const chart = await open(g.feed);
    const loading = chart.setSymbol('BBB');
    await settle();
    void (chart as unknown as Paging).loadMore();
    await settle();
    expect(g.requests.filter((r) => r.to !== undefined)).toEqual([]);
    for (const release of g.held) release();
    await loading;
  });

  it('does not hand a superseded page request to the new series, nor let it clear its own', async () => {
    const g = gated((req) => req.to !== undefined);
    const chart = await open(g.feed);
    const paging = chart as unknown as Paging;
    const old = paging.loadMore();
    await chart.setSymbol('BBB');
    const next = paging.loadMore();
    expect(next).not.toBe(old);
    expect(g.requests.filter((r) => r.to !== undefined).map((r) => r.symbol)).toEqual([
      'AAA',
      'BBB',
    ]);
    g.held[0]!();
    await old;
    expect(paging.loadMore()).toBe(next);
    g.held[1]!();
    await next;
  });

  it('drops a queued resync when another load starts', async () => {
    const g = gated((req) => req.fresh === true || req.symbol === 'BBB');
    const chart = await open(g.feed);
    g.resyncs[0]!();
    g.resyncs[0]!(); // queued behind the first
    const loading = chart.setSymbol('BBB');
    await settle();
    g.held[0]!(); // the first resync (old series) finishes
    await settle();
    expect(g.requests.filter((r) => r.fresh && r.symbol === 'BBB')).toEqual([]);
    for (const release of g.held) release();
    await loading;
  });
});
