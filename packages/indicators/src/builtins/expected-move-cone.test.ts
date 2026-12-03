import { describe, expect, it } from 'vitest';
import { resolveOutputs, usesOptions, optionsHorizonDays } from '../resolve';
import { IndicatorRuntime } from '../runtime';
import { barAt, randomBars, slice } from '../test-utils';
import type { OptionsTermData } from '../types';
import { EXPECTED_MOVE_CONE } from './expected-move-cone';
import './index';

const DAY = 86_400;
const bars = randomBars(30, 5, 1_700_000_000, DAY);
const last = bars.close[29]!;

const term: OptionsTermData = {
  asOf: 1_700_000_000,
  spot: 100,
  horizonDays: 90,
  expiries: [
    { t: 1_700_000_000 + 0.1 * DAY, days: 0.1, iv: 0.4 },
    { t: 1_700_000_000 + 7 * DAY, days: 7, iv: 0.3 },
    { t: 1_700_000_000 + 30 * DAY, days: 30, iv: 0.25 },
    { t: 1_700_000_000 + 60 * DAY, days: 60, iv: 0.2 },
  ],
};

function run(inputs: Record<string, number | boolean | string> = {}, options = term) {
  const rt = new IndicatorRuntime({ context: { options } });
  rt.add({ id: 'x', type: 'expected-move-cone', inputs });
  rt.setBars(bars);
  return rt;
}

describe('expected-move-cone (OEM)', () => {
  it('draws spot +- spot * iv * sqrt(days / 365) at each expiry within the horizon', () => {
    const rt = run();
    expect(rt.status('x')).toEqual({ state: 'ok' });
    const cone = rt.result('x')!.cones!['cone']!;
    expect(cone.spot).toBe(last);
    // 1 month: the 60-day expiry is out; a quarter-day floor applies to the 0.1-day one.
    expect(Array.from(cone.t)).toEqual(term.expiries.slice(0, 3).map((e) => e.t));
    const move = (days: number, iv: number) => last * iv * Math.sqrt(days / 365);
    expect(cone.upper[0]).toBeCloseTo(last + move(0.25, 0.4), 10);
    expect(cone.lower[0]).toBeCloseTo(last - move(0.25, 0.4), 10);
    expect(cone.upper[2]).toBeCloseTo(last + move(30, 0.25), 10);
    expect(cone.lower[2]).toBeCloseTo(last - move(30, 0.25), 10);
  });

  it('scales with sigma and widens the horizon', () => {
    const wide = run({ horizon: '3m', sigma: 2 }).result('x')!.cones!['cone']!;
    expect(wide.t.length).toBe(4);
    expect(wide.upper[3]! - last).toBeCloseTo(2 * last * 0.2 * Math.sqrt(60 / 365), 10);
  });

  it('falls back to the nearest expiry when none is within the horizon', () => {
    const far: OptionsTermData = { ...term, expiries: term.expiries.slice(2) };
    const cone = run({ horizon: '1w' }, far).result('x')!.cones!['cone']!;
    expect(Array.from(cone.t)).toEqual([far.expiries[0]!.t]);
  });

  it('never draws a negative lower curve', () => {
    const cone = run(
      { sigma: 5 },
      {
        ...term,
        expiries: [{ t: term.asOf + 30 * DAY, days: 30, iv: 3 }],
      },
    ).result('x')!.cones!['cone']!;
    expect(cone.lower[0]).toBe(0);
  });

  it('is an error without listed options', () => {
    const rt = run({}, { ...term, expiries: [] });
    expect(rt.status('x')).toEqual({ state: 'error', message: 'No listed options' });
    expect(rt.result('x')!.cones).toEqual({});
  });

  it('tells listed expiries without a usable volatility from no listed options', () => {
    const rt = run({}, { ...term, expiries: [], skipped: 3 });
    expect(rt.status('x')).toEqual({ state: 'error', message: 'No usable implied volatility' });
    expect(rt.result('x')!.cones).toEqual({});
    // Skipped expiries next to usable ones do not matter.
    expect(run({}, { ...term, skipped: 2 }).status('x')).toEqual({ state: 'ok' });
  });

  it('has the TradingView legend title pieces and asks the host for its horizon', () => {
    const def = EXPECTED_MOVE_CONE;
    expect(def.shortName).toBe('OEM');
    expect(def.titleInParens).toBe(true);
    expect(usesOptions(def, {})).toBe(true);
    expect(optionsHorizonDays(def, { horizon: '1w' })).toBe(7);
    expect(optionsHorizonDays(def, { horizon: '3m' })).toBe(90);
    const [o] = resolveOutputs(def, { showMarkers: false, showFill: true });
    expect(o).toMatchObject({
      type: 'cone',
      colors: ['#2962FF', '#F23645'],
      showMarkers: false,
      showFill: true,
    });
    // Style overrides replace the colours one by one.
    const [s] = resolveOutputs(def, {}, { cone: { colors: ['#111'], lineWidth: 3 } });
    expect(s).toMatchObject({ colors: ['#111', '#F23645'], lineWidth: 3 });
  });

  it('follows the last close on live ticks', () => {
    const rt = new IndicatorRuntime({ context: { options: term } });
    rt.add({ id: 'x', type: 'expected-move-cone' });
    rt.setBars(slice(bars, 0, 29));
    const b = barAt(bars, 29);
    rt.updateBar(29, { ...b, close: b.close + 5 });
    expect(rt.result('x')!.cones!['cone']!.spot).toBe(b.close + 5);
    rt.updateBar(29, b);
    expect(rt.result('x')!.cones!['cone']!.spot).toBe(b.close);
  });
});
