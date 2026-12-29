import { listIndicators } from '@tickerglass/indicators';
import { describe, expect, it } from 'vitest';
import { t } from '../i18n';
import { canCompute, computeValues } from './compute';
import { describeStrategy } from './describe';
import { knobs } from './ideas';
import { READY, firstCondition, operandOf, usableOutputs, withLeft } from './operands';
import { pickList, type PickOptions } from './pickList';
import { wantedInstances } from './wanted';
import { newStrategy } from '@tickerglass/backtest';

const pick = (patch: Partial<PickOptions> = {}) =>
  pickList(
    { query: '', defs: listIndicators(), onChart: [], prices: [], mode: 'condition', ...patch },
    t,
  );
const labels = (patch: Partial<PickOptions>) =>
  pick(patch).flatMap((s) => s.items.map((i) => i.label));

describe('pickList', () => {
  it('offers every indicator, and says which ones a rule cannot read', () => {
    const items = pick().flatMap((s) => s.items);
    for (const d of listIndicators()) {
      const item = items.find((i) => i.key === d.id);
      expect(item, d.id).toBeDefined();
      expect(!!item!.disabled, d.id).toBe(usableOutputs(d).length === 0);
    }
  });

  it('finds an indicator, a ready condition and a single pattern', () => {
    expect(labels({ query: 'aroon' })).toContain('Aroon');
    expect(labels({ query: 'golden cross' })[0]).toMatch(/^Golden cross/);
    const hammer = pick({ query: 'hammer' })
      .flatMap((s) => s.items)
      .find((i) => i.label === 'Hammer')!;
    expect(hammer.pick()).toMatchObject({ operand: { type: 'candle-patterns' } });
    expect(labels({ query: 'zzzz' })).toEqual([]);
  });

  it('keeps marks and ready conditions off the right-hand side', () => {
    expect(labels({ mode: 'right', query: 'hammer' })).toEqual([]);
    expect(labels({ mode: 'right' })[0]).toBe('A number');
  });
});

describe('first conditions', () => {
  it('exist for every usable indicator, with every output', () => {
    for (const d of listIndicators())
      for (const o of usableOutputs(d)) {
        const c = firstCondition(operandOf(d, o.id));
        expect(c.kind, `${d.id}.${o.id}`).toBe(o.type === 'shape' ? 'signal' : 'compare');
      }
  });

  it('reads averages against the price and oscillators against a level', () => {
    const def = (id: string) => listIndicators().find((d) => d.id === id)!;
    expect(firstCondition(operandOf(def('ema')))).toMatchObject({
      left: { kind: 'price' },
      right: { type: 'ema' },
    });
    const rsi = firstCondition(operandOf(def('rsi')));
    expect(rsi).toMatchObject({ op: 'greater', right: { kind: 'value', value: 50 } });
    // A level made for RSI is not carried over to another scale.
    expect(withLeft(rsi, operandOf(def('macd')))).not.toMatchObject({ right: { value: 50 } });
    expect(withLeft(rsi, operandOf(def('candle-patterns')))).toMatchObject({ kind: 'signal' });
  });
});

it('describes a combined rule in words, and names its slider by the comparison', () => {
  const s = newStrategy('s', 'Mine');
  const make = (id: string) => READY.find((r) => r.id === id)!.make();
  s.longEntry = { match: 'all', conditions: [make('rsiHigh'), make('golden')] };
  expect(describeStrategy(s, t)).toContain(
    'Buy when RSI is above 60 and the 50-bar average crosses above the 200-bar average.',
  );
  expect(knobs(s)[0]).toMatchObject({ label: 'level', value: 60, of: { op: 'greater' } });
});

it('computes every indicator that needs only the chart, off the chart', () => {
  const col = (fn: (i: number) => number) => Float64Array.from({ length: 600 }, (_, i) => fn(i));
  const price = (i: number) => 100 + 10 * Math.sin(i / 15) + (i % 7) / 3;
  const bars = {
    time: col((i) => 1_600_000_000 + i * 86_400),
    open: col(price),
    high: col((i) => price(i) + 2),
    low: col((i) => price(i) - 2),
    close: col((i) => price(i) + ((i % 5) - 2) / 2),
    volume: col((i) => 1000 + (i % 11) * 50),
  };
  const env = { timezone: 'UTC', session: null, interval: '1D' };
  for (const d of listIndicators()) {
    const outputs = usableOutputs(d);
    if (!outputs.length) continue;
    const op = operandOf(d);
    if (canCompute(op)) expect(computeValues(op, bars, env)?.[op.outputId], d.id).toBeDefined();
  }
});

it('brings along the chart indicator a source points at', () => {
  const sma = { ...operandOf(listIndicators().find((d) => d.id === 'sma')!) };
  const inputs = { ...sma.inputs, source: { instanceId: 'rsi1', outputId: 'rsi' } };
  const rsi = { id: 'rsi1', type: 'rsi', inputs: {} } as never;
  expect(canCompute({ type: 'sma', inputs })).toBe(false);
  expect(wantedInstances([{ type: 'sma', inputs }], [rsi]).map((i) => i.id)).toEqual([
    'rsi1',
    expect.stringMatching(/^sma\|/),
  ]);
});
