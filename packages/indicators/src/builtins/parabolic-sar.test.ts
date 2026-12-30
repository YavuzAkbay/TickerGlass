import { describe, expect, it } from 'vitest';
import { BarStore } from '../bars';
import { IndicatorInstance } from '../instance';
import { barAt, randomBars, slice } from '../test-utils';
import type { BarArrays } from '../types';
import { PARABOLIC_SAR } from './parabolic-sar';

function full(bars: BarArrays): number[] {
  const store = new BarStore();
  store.setAll(bars);
  const inst = new IndicatorInstance(PARABOLIC_SAR, {});
  inst.computeAll(store);
  return Array.from(inst.result().values.sar!.subarray(0, store.length));
}

/** `n` random bars without a high / low at the given indexes. */
function holed(n: number, holes: number[]): BarArrays {
  const bars = randomBars(n);
  const high = Float64Array.from(bars.high);
  const low = Float64Array.from(bars.low);
  for (const i of holes) high[i] = low[i] = NaN;
  return { ...bars, high, low };
}

describe('Parabolic SAR with non-finite bars', () => {
  it('skips a bar without a high / low and carries on', () => {
    const out = full(holed(200, [50, 120, 121, 122]));
    out.forEach((v, i) =>
      expect(Number.isFinite(v), `bar ${i}`).toBe(![0, 50, 120, 121, 122].includes(i)),
    );
    // Untouched before the hole.
    expect(out.slice(0, 50)).toEqual(full(randomBars(200)).slice(0, 50));
  });

  it('seeds from the first two finite bars', () => {
    const out = full(holed(60, [0, 2]));
    expect(out.slice(0, 3).every(Number.isNaN)).toBe(true);
    expect(out.slice(3).every(Number.isFinite)).toBe(true);
  });

  it('updates and appends like a full recompute', () => {
    const bars = holed(120, [0, 2, 40, 41, 119]);
    const store = new BarStore();
    store.setAll(slice(bars, 0, 1));
    const live = new IndicatorInstance(PARABOLIC_SAR, {});
    live.computeAll(store);
    for (let i = 1; i < 120; i++) {
      const bar = barAt(bars, i);
      store.upsert({ ...bar, high: NaN, low: NaN });
      live.computeLast(store, 'append');
      store.upsert({ ...bar, high: bar.close + 5, low: bar.close - 5 });
      live.computeLast(store, 'update');
      store.upsert(bar);
      live.computeLast(store, 'update');
    }
    expect(Array.from(live.result().values.sar!.subarray(0, 120))).toEqual(full(bars));
  });
});
