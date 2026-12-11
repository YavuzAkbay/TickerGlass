/**
 * The golden cases whose reference is TA-Lib (`ref: talib`), with the reference
 * columns computed here by `ta-lib` (npm, pinned) instead of read from the CSV:
 * same bars, inputs, outputs and comparison as the golden test, live ticks included.
 *
 *   pnpm --filter @tickerglass/indicators test
 */
import { describe, expect, it } from 'vitest';
import * as ta from 'ta-lib';
import { BUILTIN_INDICATORS } from '../src/builtins';
import { GOLDEN_CASES, expectGolden, isCaseOf, parseCsv } from './golden-harness';

type F = Float64Array;
type Bars = Record<string, F>;
type Out = { begIdx: number; values: ArrayLike<number> };

/** Output `key` (default `values`) of TA-Lib result `r` on the bars of `b`, NaN before. */
function put<R extends { begIdx: number }>(b: Bars, r: R, key?: keyof R): F {
  const v = r[key ?? ('values' as keyof R)] as ArrayLike<number>;
  const out = new Float64Array(b['close']!.length).fill(NaN);
  for (let k = 0; k < v.length; k++) out[r.begIdx + k] = v[k]!;
  return out;
}
/** `f` applied to the defined part of `x`, a TA-Lib output fed to another call. */
function on(x: F, f: (v: F) => Out): F {
  let k = 0;
  while (k < x.length && Number.isNaN(x[k]!)) k++;
  const out = new Float64Array(x.length).fill(NaN);
  if (k === x.length) return out;
  const r = f(x.subarray(k));
  out.set(r.values, k + r.begIdx);
  return out;
}
const zip = (a: F, b: F, f: (x: number, y: number) => number) => a.map((x, i) => f(x, b[i]!));
const close = (b: Bars) => b['close']!;
const ohlcv = (b: Bars) => ({
  high: b['high']!,
  low: b['low']!,
  close: b['close']!,
  volume: b['volume']!,
});
const hl2 = (b: Bars) => zip(b['high']!, b['low']!, (h, l) => (h + l) / 2);
const hlc3 = (b: Bars) => b['high']!.map((h, i) => (h + b['low']![i]! + b['close']![i]!) / 3);
const bbands = (x: F, n: number, k: number) =>
  ta.bbands(x, { timePeriod: n, nbDevUp: k, nbDevDn: k, maType: ta.MAType.SMA });

function percentB(b: Bars, x: F, n: number, k: number) {
  const r = bbands(x, n, k);
  const [up, lo] = [put(b, r, 'outUpperBand'), put(b, r, 'outLowerBand')];
  return { pb: x.map((v, i) => (v - lo[i]!) / (up[i]! - lo[i]!)) };
}
function bbWidth(b: Bars, expansion: number, contraction: number) {
  const r = bbands(close(b), 20, 2);
  const mid = put(b, r, 'outMiddleBand');
  const lo = put(b, r, 'outLowerBand');
  const bbw = put(b, r, 'outUpperBand').map((up, i) => (100 * (up - lo[i]!)) / mid[i]!);
  return {
    bbw,
    exp: on(bbw, (x) => ta.max(x, { timePeriod: expansion })),
    con: on(bbw, (x) => ta.min(x, { timePeriod: contraction })),
  };
}
function rsi(b: Bars, n: number, ma: 'SMA' | 'WMA', maLength: number, bbMult?: number) {
  const r = put(b, ta.rsi(close(b), { timePeriod: n }));
  const avg = on(r, (x) => (ma === 'SMA' ? ta.sma : ta.wma)(x, { timePeriod: maLength }));
  const sd = on(r, (x) => ta.stddev(x, { timePeriod: maLength, nbDev: 1 }));
  const band = (sign: number) =>
    bbMult === undefined ? r.map(() => NaN) : zip(avg, sd, (m, s) => m + sign * s * bbMult);
  return { rsi: r, ma: avg, bbUpper: band(1), bbLower: band(-1) };
}
const aroon = (b: Bars, n: number) => {
  const r = ta.aroon(ohlcv(b), { timePeriod: n });
  return { up: put(b, r, 'outAroonUp'), down: put(b, r, 'outAroonDown') };
};
const cci = (b: Bars) => {
  const c = put(b, ta.cci(ohlcv(b), { timePeriod: 20 }));
  return { cci: c, ma: on(c, (x) => ta.sma(x, { timePeriod: 14 })) };
};

/** Reference columns of each `ref: talib` case (`ext`: its second series). */
const CASES: Record<string, (b: Bars, ext: Bars) => Record<string, F>> = {
  accdist: (b) => ({ ad: put(b, ta.ad(ohlcv(b))) }),
  aroon: (b) => aroon(b, 14),
  'aroon-25': (b) => aroon(b, 25),
  'bb-percent-b': (b) => percentB(b, close(b), 20, 2),
  'bb-percent-b-alt': (b) => percentB(b, hl2(b), 10, 1.5),
  'bb-width': (b) => bbWidth(b, 125, 125),
  'bb-width-alt': (b) => bbWidth(b, 50, 80),
  bollinger: (b) => {
    const r = bbands(close(b), 20, 2);
    const [basis, upper] = [put(b, r, 'outMiddleBand'), put(b, r, 'outUpperBand')];
    return { basis, upper, lower: put(b, r, 'outLowerBand') };
  },
  cci,
  correlation: (b, ext) => ({ cc: put(b, ta.correl(close(b), close(ext), { timePeriod: 20 })) }),
  'correlation-hlc3': (b, ext) => ({
    cc: put(b, ta.correl(hlc3(b), hlc3(ext), { timePeriod: 7 })),
  }),
  dema: (b) => ({ dema: put(b, ta.dema(close(b), { timePeriod: 9 })) }),
  'dema-hlc3-20': (b) => ({ dema: put(b, ta.dema(hlc3(b), { timePeriod: 20 })) }),
  ema: (b) => ({ ema: put(b, ta.ema(close(b), { timePeriod: 9 })) }),
  'ema-50': (b) => ({ ema: put(b, ta.ema(close(b), { timePeriod: 50 })) }),
  lsma: (b) => ({ lsma: put(b, ta.linearreg(close(b), { timePeriod: 25 })) }),
  mfi: (b) => ({ mf: put(b, ta.mfi(ohlcv(b), { timePeriod: 14 })) }),
  'mfi-7': (b) => ({ mf: put(b, ta.mfi(ohlcv(b), { timePeriod: 7 })) }),
  momentum: (b) => ({ mom: put(b, ta.mom(close(b), { timePeriod: 10 })) }),
  'momentum-hlc3-20': (b) => ({ mom: put(b, ta.mom(hlc3(b), { timePeriod: 20 })) }),
  roc: (b) => ({ roc: put(b, ta.roc(close(b), { timePeriod: 9 })) }),
  'roc-daily': (b) => ({ roc: put(b, ta.roc(close(b), { timePeriod: 20 })) }),
  rsi: (b) => rsi(b, 14, 'SMA', 14),
  'rsi-bb': (b) => rsi(b, 7, 'SMA', 20, 1.5),
  'rsi-wma': (b) => rsi(b, 14, 'WMA', 9),
  sma: (b) => ({ ma: put(b, ta.sma(close(b), { timePeriod: 9 })) }),
  'sma-daily': (b) => ({ ma: put(b, ta.sma(close(b), { timePeriod: 20 })) }),
  'sma-hlc3-20': (b) => ({ ma: put(b, ta.sma(hlc3(b), { timePeriod: 20 })) }),
  stdev: (b) => ({ sd: put(b, ta.stddev(close(b), { timePeriod: 20, nbDev: 1 })) }),
  'stdev-hl2': (b) => ({ sd: put(b, ta.stddev(hl2(b), { timePeriod: 7, nbDev: 1 })) }),
  tema: (b) => ({ tema: put(b, ta.tema(close(b), { timePeriod: 9 })) }),
  'tema-30': (b) => ({ tema: put(b, ta.tema(close(b), { timePeriod: 30 })) }),
  'ultimate-osc': (b) => ({
    uo: put(b, ta.ultosc(ohlcv(b), { timePeriod1: 7, timePeriod2: 14, timePeriod3: 28 })),
  }),
  'williams-r': (b) => ({ r: put(b, ta.willr(ohlcv(b), { timePeriod: 14 })) }),
  'williams-r-30': (b) => ({ r: put(b, ta.willr(ohlcv(b), { timePeriod: 30 })) }),
  wma: (b) => ({ wma: put(b, ta.wma(close(b), { timePeriod: 9 })) }),
};

const definitionFor = (name: string) =>
  [...BUILTIN_INDICATORS]
    .filter((d) => isCaseOf(name, d.id))
    .sort((a, b) => b.id.length - a.id.length)[0]!;

describe('golden cases against TA-Lib', () => {
  it('covers every ref: talib case', () => {
    const talib = GOLDEN_CASES.filter((name) => parseCsv(`${name}.csv`).ref === 'talib');
    expect(Object.keys(CASES).sort()).toEqual(talib);
  });

  it.each(Object.keys(CASES))('%s', (name) => {
    const csv = parseCsv(`${name}.csv`);
    const bars = parseCsv(csv.bars).cols;
    const ext = csv.extra ? parseCsv(csv.extra).cols : bars;
    const cols = { time: bars['time']!, ...CASES[name]!(bars, ext) };
    expectGolden(name, definitionFor(name), undefined, {}, { ...csv, cols });
  });
});
