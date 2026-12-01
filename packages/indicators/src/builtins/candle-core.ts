/**
 * Candlestick pattern detector shared by `candle-patterns` and `candle-signal`.
 * Pure functions over OHLC columns, no state: a pattern is decided from bars up
 * to and including bar `i` and belongs to bar `i`, the last candle of the
 * pattern. Rules: docs/design/candle-patterns.md.
 */

import type { BoolInputDef } from '../types';

/** OHLC columns the detector reads. */
export interface CandleBars {
  readonly open: ArrayLike<number>;
  readonly high: ArrayLike<number>;
  readonly low: ArrayLike<number>;
  readonly close: ArrayLike<number>;
}

/** Detector settings (the shared inputs of both indicators). */
export interface CandleParams {
  /** Trend context lookback in bars. */
  trendBars: number;
  /** Bars for the average body / range ("long" and "small"). */
  avgBars: number;
  /** A doji's body is at most this share of its range. */
  dojiBody: number;
}

/** 1 = bullish, -1 = bearish, 0 = neutral. */
export type CandleBias = 1 | -1 | 0;

/** One candle with the measures the rules use. */
interface Candle {
  o: number;
  h: number;
  l: number;
  c: number;
  range: number;
  body: number;
  upper: number;
  lower: number;
}

/** What a rule may read besides the candles (oldest first, the last is bar `i`). */
interface RuleCtx {
  avgBody: number;
  avgRange: number;
  dojiBody: number;
}

type Trend = 'down' | 'up' | null;

const bull = (k: Candle) => k.c > k.o;
const bear = (k: Candle) => k.c < k.o;
const long = (k: Candle, x: RuleCtx) => k.body >= x.avgBody;
const small = (k: Candle, x: RuleCtx) => k.body < x.avgBody;
const doji = (k: Candle, x: RuleCtx) => k.body <= x.dojiBody * k.range;
const hammerShape = (k: Candle, x: RuleCtx) =>
  k.lower >= 2 * k.body && k.upper <= 0.1 * k.range && k.body > 0 && !doji(k, x);
const invertedShape = (k: Candle, x: RuleCtx) =>
  k.upper >= 2 * k.body && k.lower <= 0.1 * k.range && k.body > 0 && !doji(k, x);

interface PatternSpec {
  /** Output id and input (toggle) id. */
  id: string;
  /** Toggle label. */
  name: string;
  /** Short marker text on the chart. */
  text: string;
  bias: CandleBias;
  /** Candles in the pattern (the last is bar `i`). */
  candles: 1 | 2 | 3;
  /** Trend context required before the pattern's first candle. */
  trend: Trend;
  test(k: readonly Candle[], x: RuleCtx): boolean;
}

/** Definition order = output order. */
export const CANDLE_RULES = [
  {
    id: 'doji',
    name: 'Doji',
    text: 'Doji',
    bias: 0,
    candles: 1,
    trend: null,
    test: ([k], x) => doji(k!, x),
  },
  {
    id: 'dragonflyDoji',
    name: 'Dragonfly Doji',
    text: 'Dragonfly',
    bias: 1,
    candles: 1,
    trend: null,
    test: ([k], x) => doji(k!, x) && k!.upper <= 0.1 * k!.range && k!.lower >= 0.6 * k!.range,
  },
  {
    id: 'gravestoneDoji',
    name: 'Gravestone Doji',
    text: 'Gravestone',
    bias: -1,
    candles: 1,
    trend: null,
    test: ([k], x) => doji(k!, x) && k!.lower <= 0.1 * k!.range && k!.upper >= 0.6 * k!.range,
  },
  {
    id: 'hammer',
    name: 'Hammer',
    text: 'Hammer',
    bias: 1,
    candles: 1,
    trend: 'down',
    test: ([k], x) => hammerShape(k!, x),
  },
  {
    id: 'hangingMan',
    name: 'Hanging Man',
    text: 'Hanging Man',
    bias: -1,
    candles: 1,
    trend: 'up',
    test: ([k], x) => hammerShape(k!, x),
  },
  {
    id: 'invertedHammer',
    name: 'Inverted Hammer',
    text: 'Inv. Hammer',
    bias: 1,
    candles: 1,
    trend: 'down',
    test: ([k], x) => invertedShape(k!, x),
  },
  {
    id: 'shootingStar',
    name: 'Shooting Star',
    text: 'Shooting Star',
    bias: -1,
    candles: 1,
    trend: 'up',
    test: ([k], x) => invertedShape(k!, x),
  },
  {
    id: 'bullishMarubozu',
    name: 'Bullish Marubozu',
    text: 'Marubozu',
    bias: 1,
    candles: 1,
    trend: null,
    test: ([k], x) => bull(k!) && k!.body >= 0.95 * k!.range && long(k!, x),
  },
  {
    id: 'bearishMarubozu',
    name: 'Bearish Marubozu',
    text: 'Marubozu',
    bias: -1,
    candles: 1,
    trend: null,
    test: ([k], x) => bear(k!) && k!.body >= 0.95 * k!.range && long(k!, x),
  },
  {
    id: 'bullishEngulfing',
    name: 'Bullish Engulfing',
    text: 'Engulfing',
    bias: 1,
    candles: 2,
    trend: 'down',
    test: ([p, c]) => bear(p!) && bull(c!) && c!.o <= p!.c && c!.c >= p!.o && c!.body > p!.body,
  },
  {
    id: 'bearishEngulfing',
    name: 'Bearish Engulfing',
    text: 'Engulfing',
    bias: -1,
    candles: 2,
    trend: 'up',
    test: ([p, c]) => bull(p!) && bear(c!) && c!.o >= p!.c && c!.c <= p!.o && c!.body > p!.body,
  },
  {
    id: 'bullishHarami',
    name: 'Bullish Harami',
    text: 'Harami',
    bias: 1,
    candles: 2,
    trend: 'down',
    test: ([p, c], x) =>
      bear(p!) &&
      long(p!, x) &&
      bull(c!) &&
      c!.body < p!.body &&
      c!.o >= p!.c &&
      c!.o <= p!.o &&
      c!.c >= p!.c &&
      c!.c <= p!.o,
  },
  {
    id: 'bearishHarami',
    name: 'Bearish Harami',
    text: 'Harami',
    bias: -1,
    candles: 2,
    trend: 'up',
    test: ([p, c], x) =>
      bull(p!) &&
      long(p!, x) &&
      bear(c!) &&
      c!.body < p!.body &&
      c!.o >= p!.o &&
      c!.o <= p!.c &&
      c!.c >= p!.o &&
      c!.c <= p!.c,
  },
  {
    id: 'piercingLine',
    name: 'Piercing Line',
    text: 'Piercing',
    bias: 1,
    candles: 2,
    trend: 'down',
    test: ([p, c], x) =>
      bear(p!) && long(p!, x) && bull(c!) && c!.o < p!.c && c!.c > (p!.o + p!.c) / 2 && c!.c < p!.o,
  },
  {
    id: 'darkCloudCover',
    name: 'Dark Cloud Cover',
    text: 'Dark Cloud',
    bias: -1,
    candles: 2,
    trend: 'up',
    test: ([p, c], x) =>
      bull(p!) && long(p!, x) && bear(c!) && c!.o > p!.c && c!.c < (p!.o + p!.c) / 2 && c!.c > p!.o,
  },
  {
    id: 'tweezerBottom',
    name: 'Tweezer Bottom',
    text: 'Tweezer Btm',
    bias: 1,
    candles: 2,
    trend: 'down',
    test: ([p, c], x) => bear(p!) && bull(c!) && Math.abs(c!.l - p!.l) <= 0.1 * x.avgRange,
  },
  {
    id: 'tweezerTop',
    name: 'Tweezer Top',
    text: 'Tweezer Top',
    bias: -1,
    candles: 2,
    trend: 'up',
    test: ([p, c], x) => bull(p!) && bear(c!) && Math.abs(c!.h - p!.h) <= 0.1 * x.avgRange,
  },
  {
    id: 'morningStar',
    name: 'Morning Star',
    text: 'Morning Star',
    bias: 1,
    candles: 3,
    trend: 'down',
    test: ([a, b, c], x) =>
      bear(a!) &&
      long(a!, x) &&
      small(b!, x) &&
      Math.max(b!.o, b!.c) < a!.c &&
      bull(c!) &&
      c!.c > (a!.o + a!.c) / 2,
  },
  {
    id: 'eveningStar',
    name: 'Evening Star',
    text: 'Evening Star',
    bias: -1,
    candles: 3,
    trend: 'up',
    test: ([a, b, c], x) =>
      bull(a!) &&
      long(a!, x) &&
      small(b!, x) &&
      Math.min(b!.o, b!.c) > a!.c &&
      bear(c!) &&
      c!.c < (a!.o + a!.c) / 2,
  },
  {
    id: 'threeWhiteSoldiers',
    name: 'Three White Soldiers',
    text: '3 Soldiers',
    bias: 1,
    candles: 3,
    trend: 'down',
    test: (ks, x) =>
      ks.every((k) => bull(k) && long(k, x) && k.upper <= 0.3 * k.body) &&
      [1, 2].every(
        (n) => ks[n]!.c > ks[n - 1]!.c && ks[n]!.o >= ks[n - 1]!.o && ks[n]!.o <= ks[n - 1]!.c,
      ),
  },
  {
    id: 'threeBlackCrows',
    name: 'Three Black Crows',
    text: '3 Crows',
    bias: -1,
    candles: 3,
    trend: 'up',
    test: (ks, x) =>
      ks.every((k) => bear(k) && long(k, x) && k.lower <= 0.3 * k.body) &&
      [1, 2].every(
        (n) => ks[n]!.c < ks[n - 1]!.c && ks[n]!.o >= ks[n - 1]!.c && ks[n]!.o <= ks[n - 1]!.o,
      ),
  },
] as const satisfies readonly PatternSpec[];

export type CandlePatternId = (typeof CANDLE_RULES)[number]['id'];

export const CANDLE_PATTERN_IDS: readonly CandlePatternId[] = CANDLE_RULES.map((p) => p.id);

/** Shared by Candlestick Patterns and Candlestick Signal (same detector, same inputs). */
export const CANDLE_CORE_INPUTS = {
  trendBars: {
    kind: 'int',
    label: 'Trend lookback (bars)',
    default: 5,
    min: 2,
    max: 50,
    tooltip: 'A downtrend is a close below the close this many bars earlier (uptrend: above).',
  },
  avgBars: {
    kind: 'int',
    label: 'Average candle (bars)',
    default: 14,
    min: 5,
    max: 100,
    hideInTitle: true,
    tooltip: 'Bars for the average body and range that decide "long" and "small" candles.',
  },
  dojiBody: {
    kind: 'float',
    label: 'Doji body (share of range)',
    default: 0.1,
    min: 0.01,
    max: 0.3,
    step: 0.01,
    hideInTitle: true,
    tooltip: 'A doji has a body of at most this share of its range.',
  },
} as const;

/** One on/off toggle per pattern, labelled with the pattern's name. */
export const CANDLE_TOGGLE_INPUTS = Object.fromEntries(
  CANDLE_RULES.map((p) => [
    p.id,
    { kind: 'bool', label: p.name, default: true, hideInTitle: true, group: 'Patterns' },
  ]),
) as Record<CandlePatternId, BoolInputDef>;

/** Candle `k` bars back from `i`; null if it has a non-finite price or no range. */
function candleAt(bars: CandleBars, i: number, k: number): Candle | null {
  const j = i - k;
  const o = bars.open[j]!;
  const h = bars.high[j]!;
  const l = bars.low[j]!;
  const c = bars.close[j]!;
  const range = h - l;
  if (!Number.isFinite(o + h + l + c) || !(range > 0)) return null;
  return {
    o,
    h,
    l,
    c,
    range,
    body: Math.abs(c - o),
    upper: h - Math.max(o, c),
    lower: Math.min(o, c) - l,
  };
}

/** Mean body and range of the `n` bars before bar `first` (NaN where a price is missing). */
function averages(bars: CandleBars, first: number, n: number): { body: number; range: number } {
  let body = 0;
  let range = 0;
  for (let j = first - n; j < first; j++) {
    body += Math.abs(bars.close[j]! - bars.open[j]!);
    range += bars.high[j]! - bars.low[j]!;
  }
  return { body: body / n, range: range / n };
}

/**
 * The patterns that end on bar `i`, in definition order. `enabled` filters
 * which patterns are evaluated (all when omitted). Bars before the first
 * candle must cover `avgBars` (and `trendBars + 1` for patterns with a trend
 * context), else nothing is reported.
 */
export function detectCandlePatterns(
  bars: CandleBars,
  i: number,
  params: CandleParams,
  enabled?: (id: CandlePatternId) => boolean,
): CandlePatternId[] {
  const { trendBars, avgBars, dojiBody } = params;
  const found: CandlePatternId[] = [];
  const candles: (Candle | null | undefined)[] = [undefined, undefined, undefined];
  const avgs: ({ body: number; range: number } | undefined)[] = [undefined, undefined, undefined];
  // undefined = not computed yet, null = computed and not a valid candle.
  const candle = (k: number): Candle | null => {
    let cd = candles[k];
    if (cd === undefined) {
      cd = candleAt(bars, i, k);
      candles[k] = cd;
    }
    return cd;
  };

  for (const spec of CANDLE_RULES as readonly PatternSpec[]) {
    if (enabled && !enabled(spec.id as CandlePatternId)) continue;
    const back = spec.candles - 1;
    const first = i - back;
    if (first < avgBars) continue;
    if (spec.trend) {
      const j = first - 1;
      if (j - trendBars < 0) continue;
      const now = bars.close[j]!;
      const then = bars.close[j - trendBars]!;
      if (spec.trend === 'down' ? !(now < then) : !(now > then)) continue;
    }
    const ks: Candle[] = [];
    for (let k = back; k >= 0; k--) {
      const cd = candle(k);
      if (!cd) break;
      ks.push(cd);
    }
    if (ks.length !== spec.candles) continue;
    const avg = (avgs[back] ??= averages(bars, first, avgBars));
    if (!Number.isFinite(avg.body + avg.range)) continue;
    if (spec.test(ks, { avgBody: avg.body, avgRange: avg.range, dojiBody }))
      found.push(spec.id as CandlePatternId);
  }
  return found;
}
