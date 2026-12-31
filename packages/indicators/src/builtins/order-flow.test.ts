import { describe, expect, it } from 'vitest';
import { orderFlowVenues, resolveOutputs, resolveInputs, usesOrderFlow } from '../resolve';
import { defineIndicator, IndicatorRegistry } from '../registry';
import { IndicatorRuntime } from '../runtime';
import { randomBars, randomFlow, barAt, slice } from '../test-utils';
import { FLOW_PARTIAL, type BarArrays, type InputValueMap, type OrderFlowColumns } from '../types';
import { parseManifest, toManifest, validateUserDefinition } from '../user-script';
import { CVD } from './cvd';
import { FOOTPRINT } from './footprint';
import { SMA } from './sma';
import { VOLUME_DELTA } from './volume-delta';

const HOUR = 3600;
const DAY = 86_400;
/** 2023-11-20 00:00 UTC, a Monday. */
const MONDAY = 1_700_438_400;

function registry(): IndicatorRegistry {
  const r = new IndicatorRegistry();
  for (const def of [CVD, VOLUME_DELTA, FOOTPRINT, SMA]) r.register(def);
  return r;
}

/** Bars every `step` seconds from Monday midnight (prices do not matter here). */
function barsEvery(n: number, step = 6 * HOUR): BarArrays {
  return randomBars(n, 4, MONDAY, step);
}

/** Flow with these deltas (NaN = no data) and coverage masks. */
function flowOf(deltas: number[], masks?: number[]): OrderFlowColumns {
  return {
    buy: deltas.map((d) => (Number.isNaN(d) ? NaN : 100 + d)),
    sell: deltas.map((d) => (Number.isNaN(d) ? NaN : 100)),
    coverage: deltas.map((d, i) => (Number.isNaN(d) ? 0 : (masks?.[i] ?? 3))),
  };
}

const cut = (f: OrderFlowColumns, from: number, to: number): OrderFlowColumns => ({
  buy: Array.from(f.buy).slice(from, to),
  sell: Array.from(f.sell).slice(from, to),
  coverage: Array.from(f.coverage).slice(from, to),
});

function run(
  type: string,
  bars: BarArrays,
  flow: OrderFlowColumns,
  inputs: InputValueMap = {},
): IndicatorRuntime {
  const rt = new IndicatorRuntime({ registry: registry() });
  rt.add({ id: 'x', type, inputs });
  rt.setBars(bars);
  rt.setOrderFlow((inputs.exchanges as 'all' | 'binance' | undefined) ?? 'all', flow);
  return rt;
}

const values = (rt: IndicatorRuntime, output: string, id = 'x') => {
  const r = rt.result(id)!;
  return Array.from(r.values[output]!.subarray(0, r.length));
};
const colors = (rt: IndicatorRuntime, output: string) => {
  const r = rt.result('x')!;
  return Array.from(r.colors[output]!.subarray(0, r.length));
};

describe('order flow helpers', () => {
  it('reads usesOrderFlow and the exchange selection from the definition and inputs', () => {
    expect(usesOrderFlow(CVD, resolveInputs(CVD))).toBe(true);
    expect(usesOrderFlow(VOLUME_DELTA, resolveInputs(VOLUME_DELTA))).toBe(true);
    expect(usesOrderFlow(FOOTPRINT, resolveInputs(FOOTPRINT))).toBe(false);
    expect(usesOrderFlow(SMA, resolveInputs(SMA))).toBe(false);
    expect(orderFlowVenues(CVD, resolveInputs(CVD))).toBe('all');
    expect(orderFlowVenues(CVD, resolveInputs(CVD, { exchanges: 'binance' }))).toBe('binance');
    expect(orderFlowVenues(SMA, resolveInputs(SMA))).toBe('all');
  });

  it('keeps order flow and footprints out of user scripts', () => {
    const def = {
      id: 'user:a',
      name: 'A',
      shortName: 'A',
      category: 'other',
      overlay: false,
      inputs: {},
      outputs: [{ type: 'plot', id: 'v', title: 'V', kind: 'line', color: '#fff' }],
      setup: () => () => {},
    };
    expect(() => validateUserDefinition(def)).not.toThrow();
    expect(() => validateUserDefinition({ ...def, usesOrderFlow: true })).toThrow(/usesOrderFlow/);
    expect(() => validateUserDefinition({ ...def, orderFlowVenues: 'all' })).toThrow(
      /orderFlowVenues/,
    );
    const manifest = toManifest(def as never);
    expect(() =>
      parseManifest({
        ...manifest,
        outputs: resolveOutputs(FOOTPRINT, resolveInputs(FOOTPRINT)),
      }),
    ).toThrow(/type/);
  });

  it('gives no flow to an instance that does not declare it', () => {
    let seen: number[] = [];
    const sneaky = defineIndicator({
      id: 'sneaky',
      name: 'Sneaky',
      shortName: 'S',
      category: 'other',
      overlay: false,
      inputs: {},
      outputs: [{ type: 'plot', id: 'v', title: 'V', kind: 'line', color: '#fff' }],
      setup: () => (c) => {
        seen = [c.flow.buy.length, c.flow.sell.length, c.flow.coverage.length, c.flow.newest];
        c.set('v', c.flow.buy[c.i]!);
      },
    });
    const r = registry();
    r.register(sneaky);
    const rt = new IndicatorRuntime({ registry: r });
    rt.add({ id: 'c', type: 'cvd' });
    rt.add({ id: 's', type: 'sneaky' });
    rt.setBars(barsEvery(4));
    rt.setOrderFlow('all', flowOf([1, 2, 3, 4]));
    expect(seen).toEqual([0, 0, 0, 0]);
    expect(rt.status('s')).toEqual({ state: 'ok' });
    expect(values(rt, 'v', 's').every(Number.isNaN)).toBe(true);
  });
});

describe('waiting and updates', () => {
  const bars = barsEvery(12);
  const flow = flowOf([1, -2, 3, -4, 5, -6, 7, -8, 9, -10, 11, -12]);

  function make(): IndicatorRuntime {
    const rt = new IndicatorRuntime({ registry: registry() });
    rt.add({ id: 'x', type: 'cvd', inputs: { reset: 'never' } });
    rt.add({
      id: 'ma',
      type: 'sma',
      inputs: { length: 2, source: { instanceId: 'x', outputId: 'cvd' } },
    });
    rt.add({ id: 'plain', type: 'sma', inputs: { length: 3 } });
    rt.add({ id: 'fp', type: 'footprint' });
    rt.setBars(bars);
    return rt;
  }

  it('waits, with its dependents, until the flow arrives; others run', () => {
    const rt = make();
    expect(rt.status('x')).toEqual({ state: 'waiting', data: 'orderFlow' });
    expect(rt.status('ma')).toEqual({ state: 'waiting', data: 'orderFlow' });
    expect(rt.status('plain')).toEqual({ state: 'ok' });
    expect(rt.status('fp')).toEqual({ state: 'ok' });
    // An update before the first full series is ignored.
    expect(rt.updateOrderFlow('all', 0, flow)).toEqual([]);
    const changes = rt.setOrderFlow('all', flow);
    expect(changes).toEqual([
      { id: 'x', from: 0 },
      { id: 'ma', from: 0 },
    ]);
    expect(rt.status('ma')).toEqual({ state: 'ok' });
    expect(values(rt, 'cvd')).toEqual([1, -1, 2, -2, 3, -3, 4, -4, 5, -5, 6, -6]);
  });

  it('only recomputes instances that read the selection that changed', () => {
    const rt = make();
    rt.setOrderFlow('all', flow);
    expect(rt.setOrderFlow('binance', flow)).toEqual([]);
    expect(rt.updateOrderFlow('binance', 11, cut(flow, 11, 12))).toEqual([]);
    // Switching the selection reads the other series.
    rt.setOrderFlow('binance', flowOf(new Array(12).fill(1)));
    rt.setInputs('x', { reset: 'never', exchanges: 'binance' });
    expect(values(rt, 'cvd')[11]).toBe(12);
  });

  it('waits for a selection that was not supplied after switching to it', () => {
    const rt = make();
    rt.setOrderFlow('all', flow);
    rt.setInputs('x', { exchanges: 'binance' });
    expect(rt.status('x')).toEqual({ state: 'waiting', data: 'orderFlow' });
  });

  it('re-runs the last bar from its snapshot, and earlier bars in full', () => {
    const rt = make();
    rt.setOrderFlow('all', flow);
    const patch = flowOf([100]);
    expect(rt.updateOrderFlow('all', 11, patch)).toEqual([
      { id: 'x', from: 11 },
      { id: 'ma', from: 11 },
    ]);
    rt.updateOrderFlow('all', 11, patch);
    expect(values(rt, 'cvd')[11]).toBe(6 + 100);
    expect(rt.updateOrderFlow('all', 3, flowOf([0, 5, -6, 7, -8, 9, -10, 11, 100]))[0]).toEqual({
      id: 'x',
      from: 0,
    });
    expect(values(rt, 'cvd')[11]).toBe(1 - 2 + 3 + 0 + 5 - 6 + 7 - 8 + 9 - 10 + 11 + 100);
    expect(() => rt.updateOrderFlow('all', 13, patch)).toThrow(RangeError);
    expect(() => rt.updateOrderFlow('all', -1, patch)).toThrow(RangeError);
  });

  it('shows a gap on a new bar until its flow arrives, instead of waiting', () => {
    const rt = make();
    rt.setBars(slice(bars, 0, 11));
    rt.setOrderFlow('all', cut(flow, 0, 11));
    rt.updateBar(11, barAt(bars, 11));
    expect(rt.status('x')).toEqual({ state: 'ok' });
    expect(values(rt, 'cvd')[11]).toBeNaN();
    rt.updateOrderFlow('all', 11, cut(flow, 11, 12));
    expect(values(rt, 'cvd')[11]).toBe(-6);
    const full = make();
    full.setOrderFlow('all', flow);
    expect(values(rt, 'cvd')).toEqual(values(full, 'cvd'));
    expect(values(rt, 'ma', 'ma')).toEqual(values(full, 'ma', 'ma'));
  });

  it('accepts flow ahead of the chart (update before the append)', () => {
    const rt = make();
    rt.setBars(slice(bars, 0, 11));
    rt.setOrderFlow('all', cut(flow, 0, 11));
    expect(rt.updateOrderFlow('all', 11, cut(flow, 11, 12))).toEqual([]);
    rt.updateBar(11, barAt(bars, 11));
    expect(values(rt, 'cvd')[11]).toBe(-6);
  });

  it('waits again when history is added in front, and clears with the data', () => {
    const rt = make();
    rt.setBars(slice(bars, 2, 12));
    rt.setOrderFlow('all', cut(flow, 2, 12));
    rt.setBars(bars);
    expect(rt.status('x')).toEqual({ state: 'waiting', data: 'orderFlow' });
    rt.setOrderFlow('all', flow);
    expect(rt.status('x')).toEqual({ state: 'ok' });
    rt.clearData();
    rt.setBars(bars);
    expect(rt.status('x')).toEqual({ state: 'waiting', data: 'orderFlow' });
  });

  it('refuses a timeframe on an order flow indicator', () => {
    const r = new IndicatorRegistry();
    r.register({
      ...CVD,
      inputs: { ...CVD.inputs, tf: { kind: 'timeframe', label: 'TF', default: '' } },
    } as never);
    const rt = new IndicatorRuntime({ registry: r });
    expect(() => rt.add({ id: 'x', type: 'cvd', inputs: { tf: '1D' } })).toThrow(/timeframe/);
  });
});

describe('volume delta', () => {
  it('is buy minus sell, coloured by sign, with gaps', () => {
    const rt = run('volume-delta', barsEvery(4), flowOf([5, -3, NaN, 0]));
    expect(values(rt, 'delta')).toEqual([5, -3, NaN, 0]);
    expect(colors(rt, 'delta')).toEqual([0, 1, 0, 0]);
  });

  it('dims one-exchange bars while the newest data has several', () => {
    const rt = run('volume-delta', barsEvery(4), flowOf([5, -3, 2, -1], [1, 1, 5, 5]));
    expect(colors(rt, 'delta')).toEqual([2, 3, 0, 1]);
  });

  it('dims partial bars, and does not count the mark as an exchange', () => {
    const p = FLOW_PARTIAL;
    const rt = run('volume-delta', barsEvery(3), flowOf([5, -3, 2], [3 | p, 1 | p, 1]));
    expect(colors(rt, 'delta')).toEqual([2, 3, 0]);
    const cvd = run('cvd', barsEvery(3), flowOf([1, 1, 1], [3 | p, 3, 3]));
    expect(values(cvd, 'coverage')).toEqual([NaN, 1, NaN]);
  });

  it('marks once where complete data begins, not every bar and not the running one', () => {
    const p = FLOW_PARTIAL;
    const cvd = (masks: number[]) =>
      values(
        run(
          'cvd',
          barsEvery(masks.length),
          flowOf(
            masks.map(() => 1),
            masks,
          ),
        ),
        'coverage',
      );
    expect(cvd([3 | p, 3 | p, 3, 3, 3])).toEqual([NaN, NaN, 1, NaN, NaN]);
    expect(cvd([3 | p, 3 | p, 3])).toEqual([NaN, NaN, NaN]);
  });

  it('dims nothing when the newest data has one exchange', () => {
    const rt = run('volume-delta', barsEvery(4), flowOf([5, -3, 2, NaN], [1, 5, 1, 0]));
    expect(colors(rt, 'delta')).toEqual([0, 1, 0, 0]);
  });

  it('restyles earlier bars when the newest coverage changes live', () => {
    const rt = run('volume-delta', barsEvery(4), flowOf([5, -3, 2, -1], [1, 1, 1, 1]));
    expect(colors(rt, 'delta')).toEqual([0, 1, 0, 1]);
    expect(rt.updateOrderFlow('all', 3, flowOf([-1], [3]))).toEqual([{ id: 'x', from: 0 }]);
    expect(colors(rt, 'delta')).toEqual([2, 3, 2, 1]);
    rt.updateOrderFlow('all', 3, flowOf([-1], [1]));
    expect(colors(rt, 'delta')).toEqual([0, 1, 0, 1]);
  });
});

describe('cumulative volume delta', () => {
  /** Four bars a day for nine days. */
  const bars = barsEvery(36);
  const ones = flowOf(new Array(36).fill(1));

  it('resets every day by default', () => {
    const rt = run('cvd', bars, ones);
    expect(values(rt, 'cvd').slice(0, 9)).toEqual([1, 2, 3, 4, 1, 2, 3, 4, 1]);
  });

  it('resets every week on Monday', () => {
    const rt = run('cvd', bars, ones, { reset: 'week' });
    const v = values(rt, 'cvd');
    expect(v[27]).toBe(28);
    expect(v[28]).toBe(1);
    expect(bars.time[28]! - MONDAY).toBe(7 * DAY);
  });

  it('keeps running when a bar is as long as the reset period', () => {
    const daily = barsEvery(9, DAY);
    const total = (reset: string, seconds: number) => {
      const rt = run('cvd', daily, flowOf(new Array(9).fill(1)), { reset });
      rt.setContext({
        timezone: 'UTC',
        session: null,
        intervalSeconds: seconds,
        timeframeSeconds: {},
        events: null,
        fundamentals: null,
        options: null,
      });
      return values(rt, 'cvd')[8];
    };
    expect(total('day', DAY)).toBe(9);
    expect(total('week', 7 * DAY)).toBe(9);
    expect(total('week', DAY)).toBe(2);
  });

  it('never resets when told not to', () => {
    expect(values(run('cvd', bars, ones, { reset: 'never' }), 'cvd')[35]).toBe(36);
  });

  it('leaves gaps without losing the total, and resets on a gap bar', () => {
    const deltas = [1, NaN, 2, 3, NaN, 4, NaN, 5];
    const rt = run('cvd', barsEvery(8), flowOf(deltas));
    expect(values(rt, 'cvd')).toEqual([1, NaN, 3, 6, NaN, 4, NaN, 9]);
  });

  it('marks the bars where the set of exchanges changes, ignoring gaps', () => {
    const flow = flowOf([1, 1, NaN, 1, 1, 1], [1, 1, 0, 1, 7, 7]);
    const rt = run('cvd', barsEvery(6), flow);
    expect(values(rt, 'coverage')).toEqual([NaN, NaN, NaN, NaN, 1, NaN]);
    // Live: the running bar loses an exchange, then gets it back.
    rt.updateOrderFlow('all', 5, flowOf([1], [3]));
    expect(values(rt, 'coverage')[5]).toBe(1);
    rt.updateOrderFlow('all', 5, flowOf([1], [7]));
    expect(values(rt, 'coverage')[5]).toBeNaN();
    const outputs = resolveOutputs(CVD, resolveInputs(CVD));
    expect(outputs.map((o) => [o.type, o.visible])).toEqual([
      ['plot', true],
      ['shape', true],
    ]);
  });

  it('live ticks equal a full computation', () => {
    const n = 200;
    const series = randomBars(n, 9, MONDAY, HOUR);
    const flow = randomFlow(n, 5, 120);
    for (const type of ['cvd', 'volume-delta']) {
      const full = run(type, series, flow);
      const live = run(type, slice(series, 0, 100), cut(flow, 0, 100));
      for (let i = 100; i < n; i++) {
        live.updateBar(i, barAt(series, i));
        live.updateOrderFlow('all', i, flowOf([999], [1]));
        live.updateOrderFlow('all', i, cut(flow, i, i + 1));
      }
      const a = live.result('x')!;
      const b = full.result('x')!;
      for (const id of Object.keys(b.values))
        expect(Array.from(a.values[id]!.subarray(0, n))).toEqual(
          Array.from(b.values[id]!.subarray(0, n)),
        );
      for (const id of Object.keys(b.colors))
        expect(Array.from(a.colors[id]!.subarray(0, n))).toEqual(
          Array.from(b.colors[id]!.subarray(0, n)),
        );
    }
  });
});

describe('footprint', () => {
  it('declares only the footprint output, resolved from its inputs', () => {
    expect(FOOTPRINT.overlay).toBe(true);
    expect(resolveOutputs(FOOTPRINT, resolveInputs(FOOTPRINT))).toEqual([
      {
        type: 'footprint',
        id: 'footprint',
        title: 'Footprint',
        visible: true,
        display: 'bidAsk',
        imbalance: 3,
        colors: ['#34C38F', '#F2626B', '#E0A93B', ''],
      },
    ]);
    const [o] = resolveOutputs(
      FOOTPRINT,
      resolveInputs(FOOTPRINT, { display: 'delta', imbalance: -1, rowSize: 5 }),
      { footprint: { colors: ['#111'], visible: false } },
    );
    expect(o).toMatchObject({
      display: 'delta',
      imbalance: 0,
      visible: false,
      colors: ['#111', '#F2626B', '#E0A93B', ''],
    });
  });

  it('computes nothing and needs no order flow from the runtime', () => {
    const rt = new IndicatorRuntime({ registry: registry() });
    rt.add({ id: 'x', type: 'footprint' });
    rt.setBars(barsEvery(5));
    expect(rt.result('x')).toMatchObject({ status: { state: 'ok' }, values: {}, colors: {} });
    expect(rt.result('x')!.length).toBe(5);
  });
});
