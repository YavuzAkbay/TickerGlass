import { newStrategy, parseStrategy, type Strategy } from '@tickerglass/backtest';
import type { Chart } from '@tickerglass/engine';
import { IndicatorRuntime } from '@tickerglass/indicators';
import { describe, expect, it, vi } from 'vitest';
import { translate, type MessageKey, type MessageParams } from '../i18n';
import { computeValues, ownOperand } from './compute';
import { describeStrategy } from './describe';
import { IDEAS, ideaPatch, isBlank, knobs, warmup } from './ideas';
import { runOnChart } from './run';

const t = (key: MessageKey, params?: MessageParams) => translate('en', key, params);

/** A deterministic daily series with trends, swings and noise. */
function series(n: number) {
  let seed = 7;
  const rand = () => (seed = (seed * 16_807) % 2_147_483_647) / 2_147_483_647;
  let price = 100;
  const time = new Float64Array(n);
  const open = new Float64Array(n);
  const high = new Float64Array(n);
  const low = new Float64Array(n);
  const close = new Float64Array(n);
  const volume = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    time[i] = 1_600_000_000 + i * 86_400;
    open[i] = price;
    price *= 1 + Math.sin(i / 40) * 0.006 + (rand() - 0.5) * 0.04;
    close[i] = price;
    high[i] = Math.max(open[i]!, price) * 1.005;
    low[i] = Math.min(open[i]!, price) * 0.995;
    volume[i] = 1000 + rand() * 500;
  }
  return { length: n, time, open, high, low, close, volume };
}

const bars = series(1000);

const chart = {
  chartType: 'candles',
  store: bars,
  rawStore: bars,
  timezone: 'UTC',
  getSymbol: () => 'AAPL',
  getInterval: () => '1D',
  getStudyData: () => null,
  setMarkers: vi.fn(),
} as unknown as Chart;

const make = (i: number): Strategy => ({ ...newStrategy('s', 'S'), ...ideaPatch(IDEAS[i]!) });
const run = (s: Strategy) => runOnChart(s, { chart, instances: [], decimals: 2 });

describe('ideas', () => {
  it.each(IDEAS.map((idea, i) => [idea.id, i] as const))(
    '%s trades with no indicator on the chart',
    (_, i) => {
      const s = make(i);
      const result = run(s);
      expect(result.missing).toEqual([]);
      expect(result.result.trades.length).toBeGreaterThan(0);
      // It survives storage unchanged.
      expect(parseStrategy(JSON.parse(JSON.stringify(s)))).toEqual(s);
    },
  );

  it('gives the numbers of the chart indicators', () => {
    const operands = [
      ownOperand('sma', { length: 20 }, 'ma'),
      ownOperand('rsi', { length: 14 }, 'rsi'),
      ownOperand('bollinger', {}, 'upper'),
      ownOperand('macd', {}, 'signal'),
    ];
    for (const op of operands) {
      // The chart's indicator worker runs this runtime.
      const runtime = new IndicatorRuntime();
      runtime.setBars(bars);
      runtime.add({ id: 'x', type: op.type, inputs: op.inputs as Record<string, number> });
      const want = runtime.result('x')!.values[op.outputId]!.subarray(0, bars.length);
      const got = computeValues(op, bars, { timezone: 'UTC', session: null, interval: '1D' })!;
      expect([...got[op.outputId]!]).toEqual([...want]);
    }
  });

  it('knows an untouched strategy', () => {
    const s = newStrategy('s', 'S');
    expect(isBlank(s)).toBe(true);
    expect(isBlank(make(0))).toBe(false);
    s.settings.stopLossPct = 5;
    expect(isBlank(s)).toBe(false);
  });
});

describe('knobs', () => {
  const labels = (i: number) => knobs(make(i)).map((k) => k.label);

  it('offers at most three plain numbers per idea', () => {
    expect(labels(0)).toEqual(['fast', 'slow', 'stop']);
    expect(labels(1)).toEqual(['level', 'level', 'stop']);
    expect(labels(2)).toEqual(['range', 'stop']);
    expect(labels(3)).toEqual(['rise', 'within', 'stop']);
    expect(labels(4)).toEqual(['average', 'stop']);
    expect(labels(5)).toEqual(['stop']);
  });

  it('changes every use of the number and the sentence follows', () => {
    const s = make(0);
    const next = { ...s, ...knobs(s)[0]!.apply(10) };
    expect(describeStrategy(next, t)).toBe(
      'Buy when the 10-bar average crosses above the 50-bar average. ' +
        'Sell when the 10-bar average crosses below the 50-bar average.',
    );
    expect(warmup(next)).toBe(50);
    expect(run(next).missing).toEqual([]);
  });

  const lengths = (s: Strategy) =>
    knobs(s)
      .filter((k) => k.unit === 'bars')
      .map((k) => k.value);
  const drag = (s: Strategy, i: number, v: number): Strategy => ({
    ...s,
    ...knobs(s)[i]!.apply(v),
  });

  it('never fuses the fast and slow averages while one is dragged', () => {
    let s = make(0);
    for (const v of [40, 50, 60]) s = drag(s, 0, v);
    expect(lengths(s)).toEqual([49, 50]);
    s = drag(drag(s, 0, 20), 1, 10);
    expect(lengths(s)).toEqual([20, 21]);
  });

  it('separates averages that were saved with one length', () => {
    const s = make(0);
    for (const k of ['longEntry', 'longExit'] as const) {
      const c = s[k].conditions[0]!;
      if (c.kind === 'compare') c.left = structuredClone(c.right) as typeof c.left;
    }
    expect(labels(0)).toEqual(['fast', 'slow', 'stop']);
    expect(knobs(s).map((k) => k.label)).toEqual(['fast', 'slow', 'stop']);
    // Entry and exit still move together, side by side.
    expect(describeStrategy(drag(s, 0, 10), t)).toBe(
      'Buy when the 10-bar average crosses above the 50-bar average. ' +
        'Sell when the 10-bar average crosses below the 50-bar average.',
    );
    expect(lengths(drag(s, 1, 80))).toEqual([50, 80]);
    // Neither goes past the other.
    expect(lengths(drag(s, 0, 60))).toEqual([50, 50]);
  });

  it('keeps moving windows of both rules together', () => {
    const s = make(3);
    const next = { ...s, ...knobs(s)[1]!.apply(4) };
    expect(next.longEntry.conditions[0]).toMatchObject({ bars: 4 });
    expect(next.longExit.conditions[0]).toMatchObject({ bars: 4 });
  });
});
