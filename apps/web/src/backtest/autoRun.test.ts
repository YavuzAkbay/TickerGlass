import { newStrategy, type Strategy } from '@tickerglass/backtest';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { IDEAS, ideaPatch } from './ideas';

const h = vi.hoisted(() => ({
  i: 0,
  effects: [] as ({ deps: unknown[]; cleanup?: unknown } | undefined)[],
  refs: [] as { current: unknown }[],
  r: 0,
  view: { symbol: 'AAPL', interval: '1D', chartType: 'line' },
  runs: vi.fn(() => ({ missing: [] })),
}));

/** Minimal hook runtime: effects run during render when their deps changed. */
vi.mock('react', () => ({
  useState: (init: unknown) => [init, () => {}],
  useMemo: (fn: () => unknown) => fn(),
  useCallback: <T>(fn: T) => fn,
  useRef: (init: unknown) => (h.refs[h.r++] ??= { current: init }),
  useEffect: (fn: () => unknown, deps?: unknown[]) => {
    const i = h.i++;
    const prev = h.effects[i];
    // `timed` is a stable useCallback; here it is a new function per render.
    const same = (d: unknown, k: number) => typeof d === 'function' || Object.is(d, deps![k]);
    if (prev && deps && prev.deps.every(same)) return;
    if (typeof prev?.cleanup === 'function') prev.cleanup();
    h.effects[i] = { deps: deps ?? [], cleanup: fn() };
  },
}));
const instances = vi.hoisted(() => [] as never[]);
vi.mock('../indicators/store', () => ({
  useIndicatorStore: Object.assign((sel: (s: unknown) => unknown) => sel({ instances }), {
    getState: () => ({ instances }),
  }),
}));
vi.mock('../store/chart', () => ({
  getActiveSession: () => null,
  getChart: () => ({}),
  useChartStore: Object.assign((sel: (s: unknown) => unknown) => sel({ chart: null }), {
    getState: () => ({ symbolInfo: null }),
  }),
}));
vi.mock('../store/chartView', () => ({
  useChartView: (sel: (s: unknown) => unknown) => sel(h.view),
}));
vi.mock('./background', () => ({ createBackground: vi.fn() }));
vi.mock('./run', () => ({
  BacktestError: class extends Error {},
  effectiveOperand: (op: unknown) => op,
  runOnChart: h.runs,
  showRun: vi.fn(),
}));

import { useAutoRun } from './autoRun';

const strategy: Strategy = { ...newStrategy('s', 'S'), ...ideaPatch(IDEAS[0]!) };
// Not React: the mocked hooks let it be called as a plain function.
const autoRun = useAutoRun;
const render = () => {
  h.i = 0;
  h.r = 0;
  autoRun(strategy);
  vi.advanceTimersByTime(5000);
};

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('window', globalThis);
});

describe('useAutoRun', () => {
  it('runs again when the chart type changes, and only then', () => {
    render();
    h.runs.mockClear();
    render();
    expect(h.runs).not.toHaveBeenCalled();
    h.view.chartType = 'heikinAshi';
    render();
    expect(h.runs).toHaveBeenCalled();
  });
});
