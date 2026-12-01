import { describe, expect, it } from 'vitest';
import { BarStore } from '../bars';
import { IndicatorInstance } from '../instance';
import { randomBars, slice } from '../test-utils';
import {
  CANDLE_PATTERN_IDS,
  CANDLE_RULES,
  detectCandlePatterns,
  type CandleBars,
  type CandleParams,
  type CandlePatternId,
} from './candle-core';
import { CANDLE_PATTERNS } from './candle-patterns';
import { CANDLE_SIGNAL } from './candle-signal';

/** [open, high, low, close] */
type Row = readonly [number, number, number, number];

const DEFAULTS: CandleParams = { trendBars: 5, avgBars: 14, dojiBody: 0.1 };

/**
 * Context bars each with body 1 and range 2 (so average body 1, average range
 * 2), ending on a close of 100 (`scale` 1). `down`: 120 -> 100, `up`: 80 -> 100.
 * `scale` multiplies the body and range (average body `scale`, average range
 * `2 * scale`), for tests that need an exactly representable `0.1 * avgRange`.
 */
function prefix(trend: 'down' | 'up', n = 20, scale = 1): Row[] {
  const rows: Row[] = [];
  for (let k = 0; k < n; k++) {
    if (trend === 'down') {
      const o = 100 + (n - k);
      rows.push([o, o + 0.5 * scale, o - 1.5 * scale, o - scale]);
    } else {
      const o = 100 - (n - k);
      rows.push([o, o + 1.5 * scale, o - 0.5 * scale, o + scale]);
    }
  }
  return rows;
}

function columns(rows: readonly Row[]): CandleBars & { n: number } {
  return {
    n: rows.length,
    open: rows.map((r) => r[0]),
    high: rows.map((r) => r[1]),
    low: rows.map((r) => r[2]),
    close: rows.map((r) => r[3]),
  };
}

function store(rows: readonly Row[]): BarStore {
  const f = (k: number) => Float64Array.from(rows, (r) => r[k]!);
  const s = new BarStore();
  s.setAll({
    time: Float64Array.from(rows, (_, i) => i * 60),
    open: f(0),
    high: f(1),
    low: f(2),
    close: f(3),
    volume: new Float64Array(rows.length).fill(1000),
  });
  return s;
}

/** Patterns ending on the last bar. */
function lastBar(rows: readonly Row[], params: Partial<CandleParams> = {}): CandlePatternId[] {
  return detectCandlePatterns(columns(rows), rows.length - 1, { ...DEFAULTS, ...params });
}

interface Scenario {
  id: CandlePatternId;
  trend: 'down' | 'up';
  rows: Row[];
  /** Each negative breaks one condition of the positive. */
  negatives: { why: string; trend?: 'down' | 'up'; rows: Row[] }[];
}

const SCENARIOS: Scenario[] = [
  {
    id: 'doji',
    trend: 'down',
    rows: [[100, 101, 99, 100.1]],
    negatives: [{ why: 'body above 10% of the range', rows: [[100, 101, 99, 100.5]] }],
  },
  {
    id: 'dragonflyDoji',
    trend: 'down',
    rows: [[100, 100.1, 98, 100.05]],
    negatives: [{ why: 'upper shadow too long', rows: [[100, 101, 98, 100.05]] }],
  },
  {
    id: 'gravestoneDoji',
    trend: 'down',
    rows: [[100, 102, 99.9, 100.05]],
    negatives: [{ why: 'lower shadow too long', rows: [[100, 102, 99, 100.05]] }],
  },
  {
    id: 'hammer',
    trend: 'down',
    rows: [[99, 99.6, 97, 99.5]],
    negatives: [
      { why: 'uptrend', trend: 'up', rows: [[99, 99.6, 97, 99.5]] },
      { why: 'lower shadow under twice the body', rows: [[99, 99.6, 98.5, 99.5]] },
      { why: 'upper shadow too long', rows: [[99, 100.5, 97, 99.5]] },
    ],
  },
  {
    id: 'hangingMan',
    trend: 'up',
    rows: [[99, 99.6, 97, 99.5]],
    negatives: [{ why: 'downtrend', trend: 'down', rows: [[99, 99.6, 97, 99.5]] }],
  },
  {
    id: 'invertedHammer',
    trend: 'down',
    rows: [[99, 101.6, 98.9, 99.5]],
    negatives: [
      { why: 'uptrend', trend: 'up', rows: [[99, 101.6, 98.9, 99.5]] },
      { why: 'lower shadow too long', rows: [[99, 101.6, 98, 99.5]] },
    ],
  },
  {
    id: 'shootingStar',
    trend: 'up',
    rows: [[99, 101.6, 98.9, 99.5]],
    negatives: [{ why: 'downtrend', trend: 'down', rows: [[99, 101.6, 98.9, 99.5]] }],
  },
  {
    id: 'bullishMarubozu',
    trend: 'up',
    rows: [[99, 101, 99, 101]],
    negatives: [
      { why: 'body under 95% of the range', rows: [[99, 101, 98, 100]] },
      { why: 'body under the average body', rows: [[99, 99.8, 99, 99.8]] },
      { why: 'bearish candle', rows: [[101, 101, 99, 99]] },
    ],
  },
  {
    id: 'bearishMarubozu',
    trend: 'down',
    rows: [[101, 101, 99, 99]],
    negatives: [{ why: 'body under 95% of the range', rows: [[101, 101.2, 99, 99]] }],
  },
  {
    id: 'bullishEngulfing',
    trend: 'down',
    rows: [
      [100, 100.2, 98.8, 99],
      [98.8, 101.2, 98.6, 101],
    ],
    negatives: [
      {
        why: 'uptrend',
        trend: 'up',
        rows: [
          [100, 100.2, 98.8, 99],
          [98.8, 101.2, 98.6, 101],
        ],
      },
      {
        why: 'opens above the previous close',
        rows: [
          [100, 100.2, 98.8, 99],
          [99.2, 101.2, 99, 101],
        ],
      },
      {
        why: 'does not reach the previous open',
        rows: [
          [100, 100.2, 98.8, 99],
          [98.8, 100.2, 98.6, 99.9],
        ],
      },
    ],
  },
  {
    id: 'bearishEngulfing',
    trend: 'up',
    rows: [
      [100, 101.2, 99.8, 101],
      [101.2, 101.4, 98.8, 99],
    ],
    negatives: [
      {
        why: 'downtrend',
        trend: 'down',
        rows: [
          [100, 101.2, 99.8, 101],
          [101.2, 101.4, 98.8, 99],
        ],
      },
      {
        why: 'body not larger',
        rows: [
          [100, 101.2, 99.8, 101],
          [101, 101.2, 99.8, 100],
        ],
      },
    ],
  },
  {
    id: 'bullishHarami',
    trend: 'down',
    rows: [
      [100, 100.2, 97.8, 98],
      [98.5, 99.4, 98.4, 99.2],
    ],
    negatives: [
      {
        why: 'uptrend',
        trend: 'up',
        rows: [
          [100, 100.2, 97.8, 98],
          [98.5, 99.4, 98.4, 99.2],
        ],
      },
      {
        why: 'first body not long',
        rows: [
          [100, 100.1, 99.4, 99.5],
          [99.6, 99.9, 99.5, 99.8],
        ],
      },
      {
        why: 'opens outside the first body',
        rows: [
          [100, 100.2, 97.8, 98],
          [97.9, 99.4, 97.8, 99.2],
        ],
      },
    ],
  },
  {
    id: 'bearishHarami',
    trend: 'up',
    rows: [
      [100, 102.2, 99.8, 102],
      [101.5, 101.6, 100.6, 100.8],
    ],
    negatives: [
      {
        why: 'downtrend',
        trend: 'down',
        rows: [
          [100, 102.2, 99.8, 102],
          [101.5, 101.6, 100.6, 100.8],
        ],
      },
      {
        why: 'closes outside the first body',
        rows: [
          [100, 102.2, 99.8, 102],
          [101.5, 101.6, 99.6, 99.8],
        ],
      },
    ],
  },
  {
    id: 'piercingLine',
    trend: 'down',
    rows: [
      [100, 100.2, 97.8, 98],
      [97.2, 99.5, 97, 99.2],
    ],
    negatives: [
      {
        why: 'uptrend',
        trend: 'up',
        rows: [
          [100, 100.2, 97.8, 98],
          [97.2, 99.5, 97, 99.2],
        ],
      },
      {
        why: 'closes below the midpoint',
        rows: [
          [100, 100.2, 97.8, 98],
          [97.2, 99.5, 97, 98.8],
        ],
      },
      {
        why: 'opens at the previous close',
        rows: [
          [100, 100.2, 97.8, 98],
          [98, 99.5, 97.9, 99.2],
        ],
      },
    ],
  },
  {
    id: 'darkCloudCover',
    trend: 'up',
    rows: [
      [100, 102.2, 99.8, 102],
      [102.8, 103, 100.5, 100.8],
    ],
    negatives: [
      {
        why: 'downtrend',
        trend: 'down',
        rows: [
          [100, 102.2, 99.8, 102],
          [102.8, 103, 100.5, 100.8],
        ],
      },
      {
        why: 'closes below the first open',
        rows: [
          [100, 102.2, 99.8, 102],
          [102.8, 103, 99.4, 99.6],
        ],
      },
    ],
  },
  {
    id: 'tweezerBottom',
    trend: 'down',
    rows: [
      [100, 100.2, 98, 98.3],
      [98.3, 99.5, 98.05, 99.3],
    ],
    negatives: [
      {
        why: 'uptrend',
        trend: 'up',
        rows: [
          [100, 100.2, 98, 98.3],
          [98.3, 99.5, 98.05, 99.3],
        ],
      },
      {
        why: 'lows differ by more than 10% of the average range',
        rows: [
          [100, 100.2, 98, 98.3],
          [98.3, 99.5, 98.5, 99.3],
        ],
      },
    ],
  },
  {
    id: 'tweezerTop',
    trend: 'up',
    rows: [
      [100, 102, 99.8, 101.8],
      [101.8, 102.05, 100.5, 100.7],
    ],
    negatives: [
      {
        why: 'highs differ by more than 10% of the average range',
        rows: [
          [100, 102, 99.8, 101.8],
          [101.8, 101.5, 100.5, 100.7],
        ],
      },
    ],
  },
  {
    id: 'morningStar',
    trend: 'down',
    rows: [
      [100, 100.2, 97.8, 98],
      [97, 97.4, 96.5, 97.2],
      [97.5, 100, 97.4, 99.5],
    ],
    negatives: [
      {
        why: 'uptrend',
        trend: 'up',
        rows: [
          [100, 100.2, 97.8, 98],
          [97, 97.4, 96.5, 97.2],
          [97.5, 100, 97.4, 99.5],
        ],
      },
      {
        why: 'no gap down',
        rows: [
          [100, 100.2, 97.8, 98],
          [98.2, 98.6, 97.5, 98.4],
          [98.5, 100.6, 98.4, 100.5],
        ],
      },
      {
        why: 'last close below the midpoint',
        rows: [
          [100, 100.2, 97.8, 98],
          [97, 97.4, 96.5, 97.2],
          [97.5, 99, 97.4, 98.8],
        ],
      },
    ],
  },
  {
    id: 'eveningStar',
    trend: 'up',
    rows: [
      [100, 102.2, 99.8, 102],
      [103, 103.5, 102.6, 102.8],
      [102.5, 102.6, 100, 100.5],
    ],
    negatives: [
      {
        why: 'middle body not small',
        rows: [
          [100, 102.2, 99.8, 102],
          [102.5, 105, 102.4, 104.5],
          [103, 103.1, 100, 100.5],
        ],
      },
    ],
  },
  {
    id: 'threeWhiteSoldiers',
    trend: 'down',
    rows: [
      [99, 101.1, 98.9, 101],
      [100, 103.1, 99.9, 103],
      [101.5, 105.1, 101.4, 105],
    ],
    negatives: [
      {
        why: 'uptrend',
        trend: 'up',
        rows: [
          [99, 101.1, 98.9, 101],
          [100, 103.1, 99.9, 103],
          [101.5, 105.1, 101.4, 105],
        ],
      },
      {
        why: 'last open outside the previous body',
        rows: [
          [99, 101.1, 98.9, 101],
          [100, 103.1, 99.9, 103],
          [103.5, 105.6, 103.4, 105.5],
        ],
      },
      {
        why: 'long upper shadow',
        rows: [
          [99, 101.1, 98.9, 101],
          [100, 103.1, 99.9, 103],
          [101.5, 107, 101.4, 105],
        ],
      },
    ],
  },
  {
    id: 'threeBlackCrows',
    trend: 'up',
    rows: [
      [101, 101.1, 98.9, 99],
      [100, 100.1, 96.9, 97],
      [98.5, 98.6, 94.9, 95],
    ],
    negatives: [
      {
        why: 'downtrend',
        trend: 'down',
        rows: [
          [101, 101.1, 98.9, 99],
          [100, 100.1, 96.9, 97],
          [98.5, 98.6, 94.9, 95],
        ],
      },
      {
        why: 'last open below the previous close',
        rows: [
          [101, 101.1, 98.9, 99],
          [100, 100.1, 96.9, 97],
          [96.5, 96.6, 94.4, 94.5],
        ],
      },
    ],
  },
];

describe('candlestick detector', () => {
  it('has a scenario for every pattern, with unique ids and the listed names', () => {
    expect(SCENARIOS.map((s) => s.id).sort()).toEqual([...CANDLE_PATTERN_IDS].sort());
    expect(new Set(CANDLE_PATTERN_IDS).size).toBe(21);
  });

  for (const s of SCENARIOS) {
    describe(s.id, () => {
      it('fires on the hand-built pattern', () => {
        expect(lastBar([...prefix(s.trend), ...s.rows])).toContain(s.id);
      });
      for (const n of s.negatives) {
        it(`does not fire: ${n.why}`, () => {
          expect(lastBar([...prefix(n.trend ?? s.trend), ...n.rows])).not.toContain(s.id);
        });
      }
    });
  }

  it('marks a dragonfly as a doji too, and nothing else on a clean doji', () => {
    expect(lastBar([...prefix('up'), [100.5, 100.6, 98.5, 100.55]])).toEqual([
      'doji',
      'dragonflyDoji',
    ]);
    expect(lastBar([...prefix('up'), [100.5, 101.6, 99.6, 100.6]])).toEqual(['doji']);
  });

  it('marks a gravestone as a doji too', () => {
    expect(lastBar([...prefix('up'), [100, 102, 99.9, 100.05]])).toEqual([
      'doji',
      'gravestoneDoji',
    ]);
  });

  it('keeps a hammer exclusive of the doji', () => {
    expect(lastBar([...prefix('down'), [99, 99.6, 97, 99.5]])).toEqual(['hammer']);
  });

  it('never uses a candle without range', () => {
    expect(lastBar([...prefix('down'), [100, 100, 100, 100]])).toEqual([]);
    // Flat first candle of a pair, flat middle candle of a star.
    expect(
      lastBar([...prefix('down'), [100, 100, 100, 100], [98.8, 101.2, 98.6, 101]]),
    ).not.toContain('bullishEngulfing');
    expect(
      lastBar([
        ...prefix('down'),
        [100, 100.2, 97.8, 98],
        [97, 97, 97, 97],
        [97.5, 100, 97.4, 99.5],
      ]),
    ).not.toContain('morningStar');
  });

  it('needs avgBars bars before the first candle', () => {
    const doji: Row = [100, 101, 99, 100.1];
    const at = (n: number) => lastBar([...prefix('down', n), doji]);
    expect(at(13)).toEqual([]);
    expect(at(14)).toEqual(['doji']);
    // The first candle of a three-candle pattern counts: a hammer-free
    // engulfing needs avgBars bars before the first of its two candles.
    const pair: Row[] = [
      [100, 100.2, 98.8, 99],
      [98.8, 101.2, 98.6, 101],
    ];
    expect(lastBar([...prefix('down', 13), ...pair])).toEqual([]);
    expect(lastBar([...prefix('down', 14), ...pair])).toContain('bullishEngulfing');
  });

  it('needs trendBars + 1 bars before the first candle for patterns with a trend context', () => {
    const params = { trendBars: 15, avgBars: 5 };
    const hammer: Row = [99, 99.6, 97, 99.5];
    expect(lastBar([...prefix('down', 15), hammer], params)).toEqual([]);
    expect(lastBar([...prefix('down', 16), hammer], params)).toEqual(['hammer']);
    // A doji needs no trend.
    expect(lastBar([...prefix('down', 5), [100, 101, 99, 100.1]], params)).toEqual(['doji']);
  });

  it('requires a strict trend (equal closes are no trend)', () => {
    const rows = prefix('down');
    rows[rows.length - 1] = [101, 101.5, 99, 100];
    rows[rows.length - 6] = [101, 101.5, 99, 100];
    expect(lastBar([...rows, [99, 99.6, 97, 99.5]])).not.toContain('hammer');
  });

  it('uses the doji body input and the average inputs', () => {
    const rows: Row[] = [...prefix('down'), [100, 101, 99, 100.5]];
    expect(lastBar(rows)).not.toContain('doji');
    expect(lastBar(rows, { dojiBody: 0.3 })).toContain('doji');
    // Marubozu must be at least as long as the average body: average of 3 here.
    const big = prefix('down').map((r): Row => [r[0], r[0] + 3, r[0] - 3, r[0] + 3]);
    expect(lastBar([...big, [99, 101, 99, 101]])).not.toContain('bullishMarubozu');
    expect(lastBar([...prefix('down'), [99, 101, 99, 101]])).toContain('bullishMarubozu');
  });

  it('only evaluates enabled patterns', () => {
    const rows = [...prefix('down'), [100, 100.1, 98, 100.05] as Row];
    const found = detectCandlePatterns(
      columns(rows),
      rows.length - 1,
      DEFAULTS,
      (id) => id === 'doji',
    );
    expect(found).toEqual(['doji']);
  });

  it('is quiet on missing data', () => {
    const rows = [...prefix('down'), [NaN, NaN, NaN, NaN] as Row];
    expect(lastBar(rows)).toEqual([]);
    const gap = prefix('down');
    gap[10] = [NaN, NaN, NaN, NaN];
    expect(lastBar([...gap, [100, 101, 99, 100.1]])).toEqual([]);
  });

  it('decides from bars up to the marked bar only', () => {
    const rows = [...prefix('down'), [99, 99.6, 97, 99.5] as Row];
    const extended = [...rows, [200, 300, 100, 250] as Row, [1, 2, 0.5, 1.5] as Row];
    const cols = columns(extended);
    expect(detectCandlePatterns(cols, rows.length - 1, DEFAULTS)).toEqual(['hammer']);
  });
});

/**
 * A pattern with every compared value sitting exactly on its threshold. All
 * numbers are exactly representable (or, like `0.1 * 20` and `0.95 * 20`, round
 * to the exact result), so a `<=` -> `<` or `>=` -> `>` slip fails here. The
 * default context has average body 1 and average range 2.
 */
interface Edge {
  why: string;
  id: CandlePatternId;
  trend: 'down' | 'up';
  rows: Row[];
  params?: Partial<CandleParams>;
  /** Context scale, see `prefix`. */
  scale?: number;
}

const edgeRows = (e: Edge): Row[] => [...prefix(e.trend, 20, e.scale), ...e.rows];

const ON_THE_EDGE: Edge[] = [
  // doji: body 1 == 0.25 * range 4
  {
    why: 'body == dojiBody * range',
    id: 'doji',
    trend: 'down',
    params: { dojiBody: 0.25 },
    rows: [[100, 102, 98, 101]],
  },
  // dragonfly / gravestone: range 20, upper 2 (== 0.1 * 20), lower 12 (== 0.6 * 20), body 6 (== 0.3 * 20)
  {
    why: 'upper == 0.1 * range, lower == 0.6 * range, body == dojiBody * range',
    id: 'dragonflyDoji',
    trend: 'down',
    params: { dojiBody: 0.3 },
    rows: [[102, 110, 90, 108]],
  },
  {
    why: 'lower == 0.1 * range, upper == 0.6 * range, body == dojiBody * range',
    id: 'gravestoneDoji',
    trend: 'down',
    params: { dojiBody: 0.3 },
    rows: [[92, 110, 90, 98]],
  },
  // hammer family: range 20, upper 2 (== 0.1 * 20), body 6, lower 12 (== 2 * body); mirrored for the inverted shape
  {
    why: 'lower == 2 * body, upper == 0.1 * range',
    id: 'hammer',
    trend: 'down',
    rows: [[102, 110, 90, 108]],
  },
  {
    why: 'lower == 2 * body, upper == 0.1 * range',
    id: 'hangingMan',
    trend: 'up',
    rows: [[102, 110, 90, 108]],
  },
  {
    why: 'upper == 2 * body, lower == 0.1 * range',
    id: 'invertedHammer',
    trend: 'down',
    rows: [[92, 110, 90, 98]],
  },
  {
    why: 'upper == 2 * body, lower == 0.1 * range',
    id: 'shootingStar',
    trend: 'up',
    rows: [[92, 110, 90, 98]],
  },
  // marubozu: body 19 == 0.95 * range 20
  { why: 'body == 0.95 * range', id: 'bullishMarubozu', trend: 'down', rows: [[90, 110, 90, 109]] },
  { why: 'body == 0.95 * range', id: 'bearishMarubozu', trend: 'down', rows: [[109, 110, 90, 90]] },
  // engulfing: opening on the first close, and closing on the first open (both at once would make the bodies equal)
  {
    why: 'c.o == p.c',
    id: 'bullishEngulfing',
    trend: 'down',
    rows: [
      [100, 100.2, 98.8, 99],
      [99, 101.2, 98.8, 101],
    ],
  },
  {
    why: 'c.c == p.o',
    id: 'bullishEngulfing',
    trend: 'down',
    rows: [
      [100, 100.2, 98.8, 99],
      [98.5, 100.2, 98.4, 100],
    ],
  },
  {
    why: 'c.o == p.c',
    id: 'bearishEngulfing',
    trend: 'up',
    rows: [
      [100, 101.2, 99.8, 101],
      [101, 101.2, 98.8, 99],
    ],
  },
  {
    why: 'c.c == p.o',
    id: 'bearishEngulfing',
    trend: 'up',
    rows: [
      [100, 101.2, 99.8, 101],
      [101.5, 101.6, 99.9, 100],
    ],
  },
  // harami: on either edge of the first body (both at once would make the bodies equal), and p.body == avgBody
  {
    why: 'c.o == p.c',
    id: 'bullishHarami',
    trend: 'down',
    rows: [
      [100, 100.2, 97.8, 98],
      [98, 99.4, 97.9, 99],
    ],
  },
  {
    why: 'c.c == p.o',
    id: 'bullishHarami',
    trend: 'down',
    rows: [
      [100, 100.2, 97.8, 98],
      [99, 100.1, 98.9, 100],
    ],
  },
  {
    why: 'p.body == avgBody',
    id: 'bullishHarami',
    trend: 'down',
    rows: [
      [100, 100.2, 98.8, 99],
      [99.25, 99.8, 99.2, 99.75],
    ],
  },
  {
    why: 'c.o == p.c',
    id: 'bearishHarami',
    trend: 'up',
    rows: [
      [100, 102.2, 99.8, 102],
      [102, 102.1, 100.9, 101],
    ],
  },
  {
    why: 'c.c == p.o',
    id: 'bearishHarami',
    trend: 'up',
    rows: [
      [100, 102.2, 99.8, 102],
      [101, 101.1, 99.9, 100],
    ],
  },
  {
    why: 'p.body == avgBody',
    id: 'bearishHarami',
    trend: 'up',
    rows: [
      [100, 101.2, 99.8, 101],
      [100.75, 100.8, 100.2, 100.25],
    ],
  },
  // tweezers: |diff| 2 == 0.1 * average range 20
  {
    why: '|c.l - p.l| == 0.1 * avgRange',
    id: 'tweezerBottom',
    trend: 'down',
    scale: 10,
    rows: [
      [100, 101, 98, 99],
      [100.5, 102, 100, 101],
    ],
  },
  {
    why: '|c.h - p.h| == 0.1 * avgRange',
    id: 'tweezerTop',
    trend: 'up',
    scale: 10,
    rows: [
      [100, 104, 99, 102],
      [102, 106, 100, 101],
    ],
  },
  // soldiers / crows: opens on the previous body's edges (b.o == a.o and c.o == b.c, then b.o == a.c and c.o == b.o)
  {
    why: 'o == previous open, o == previous close',
    id: 'threeWhiteSoldiers',
    trend: 'down',
    rows: [
      [99, 101.1, 98.9, 101],
      [99, 103.1, 98.9, 103],
      [103, 105.1, 102.9, 105],
    ],
  },
  {
    why: 'o == previous close, o == previous open',
    id: 'threeWhiteSoldiers',
    trend: 'down',
    rows: [
      [99, 101.1, 98.9, 101],
      [101, 103.1, 100.9, 103],
      [101, 105.1, 100.9, 105],
    ],
  },
  {
    why: 'o == previous open, o == previous close',
    id: 'threeBlackCrows',
    trend: 'up',
    rows: [
      [101, 101.1, 98.9, 99],
      [101, 101.1, 96.9, 97],
      [97, 97.1, 94.9, 95],
    ],
  },
  {
    why: 'o == previous close, o == previous open',
    id: 'threeBlackCrows',
    trend: 'up',
    rows: [
      [101, 101.1, 98.9, 99],
      [99, 99.1, 96.9, 97],
      [99, 99.1, 94.9, 95],
    ],
  },
];

/** One step past an inclusive threshold, and exactly on an exclusive one. */
const PAST_THE_EDGE: Edge[] = [
  {
    why: 'body just above dojiBody * range',
    id: 'doji',
    trend: 'down',
    params: { dojiBody: 0.25 },
    rows: [[100, 102, 98, 101.5]],
  },
  { why: 'lower just under 2 * body', id: 'hammer', trend: 'down', rows: [[102, 110, 90, 108.5]] },
  {
    why: 'upper just above 0.1 * range',
    id: 'hammer',
    trend: 'down',
    rows: [[102, 110.5, 90, 108]],
  },
  {
    why: 'upper just under 2 * body',
    id: 'shootingStar',
    trend: 'up',
    rows: [[92, 110, 90, 98.5]],
  },
  {
    why: 'body just under 0.95 * range',
    id: 'bullishMarubozu',
    trend: 'down',
    rows: [[90, 110, 90, 108.5]],
  },
  {
    why: 'bodies equal (both ends on the first body)',
    id: 'bullishEngulfing',
    trend: 'down',
    rows: [
      [100, 100.2, 98.8, 99],
      [99, 100.2, 98.8, 100],
    ],
  },
  {
    why: 'bodies equal (both ends on the first body)',
    id: 'bullishHarami',
    trend: 'down',
    rows: [
      [100, 100.2, 97.8, 98],
      [98, 100.2, 97.9, 100],
    ],
  },
  {
    why: 'c.c == midpoint',
    id: 'piercingLine',
    trend: 'down',
    rows: [
      [100, 100.2, 97.8, 98],
      [97.2, 99.5, 97, 99],
    ],
  },
  {
    why: 'c.c == p.o',
    id: 'piercingLine',
    trend: 'down',
    rows: [
      [100, 100.2, 97.8, 98],
      [97.2, 100.2, 97, 100],
    ],
  },
  {
    why: 'c.o == p.c',
    id: 'darkCloudCover',
    trend: 'up',
    rows: [
      [100, 102.2, 99.8, 102],
      [102, 102.1, 100.5, 100.8],
    ],
  },
  {
    why: 'c.c == midpoint',
    id: 'darkCloudCover',
    trend: 'up',
    rows: [
      [100, 102.2, 99.8, 102],
      [102.8, 103, 100.5, 101],
    ],
  },
  {
    why: 'c.c == p.o',
    id: 'darkCloudCover',
    trend: 'up',
    rows: [
      [100, 102.2, 99.8, 102],
      [102.8, 103, 99.8, 100],
    ],
  },
  {
    why: 'lows differ by just over 0.1 * avgRange',
    id: 'tweezerBottom',
    trend: 'down',
    scale: 10,
    rows: [
      [100, 101, 98, 99],
      [100.5, 102, 100.5, 101],
    ],
  },
  {
    why: 'highs differ by just over 0.1 * avgRange',
    id: 'tweezerTop',
    trend: 'up',
    scale: 10,
    rows: [
      [100, 104, 99, 102],
      [102, 106.5, 100, 101],
    ],
  },
];

describe('candlestick detector thresholds', () => {
  for (const e of ON_THE_EDGE)
    it(`${e.id} fires exactly on the edge: ${e.why}`, () => {
      expect(lastBar(edgeRows(e), e.params)).toContain(e.id);
    });

  for (const e of PAST_THE_EDGE)
    it(`${e.id} does not fire: ${e.why}`, () => {
      expect(lastBar(edgeRows(e), e.params)).not.toContain(e.id);
    });
});

function compute(
  def: typeof CANDLE_PATTERNS | typeof CANDLE_SIGNAL,
  rows: readonly Row[],
  inputs = {},
) {
  const inst = new IndicatorInstance(def, inputs);
  inst.computeAll(store(rows));
  expect(inst.result().status).toEqual({ state: 'ok' });
  return inst.result();
}

describe('Candlestick Patterns indicator', () => {
  it('defines one shape output per pattern with the specified look', () => {
    const shapes = CANDLE_PATTERNS.outputs.filter((o) => o.type === 'shape');
    expect(shapes.map((o) => o.id)).toEqual([...CANDLE_PATTERN_IDS]);
    expect(CANDLE_PATTERNS.overlay).toBe(true);
    expect(CANDLE_PATTERNS.category).toBe('other');
    expect(CANDLE_PATTERNS.repaints).toBeUndefined();
    for (const o of shapes) {
      if (o.type !== 'shape') continue;
      const rule = CANDLE_RULES.find((r) => r.id === o.id)!;
      expect(o.size).toBe('small');
      expect(o.text).toBe(rule.text);
      expect(o.shape).toBe(rule.bias === 1 ? 'labelUp' : 'labelDown');
      expect(o.location).toBe(rule.bias === 1 ? 'belowBar' : 'aboveBar');
    }
    expect(CANDLE_RULES.find((r) => r.id === 'doji')!.bias).toBe(0);
    const inputs = CANDLE_PATTERNS.inputs;
    expect(inputs.trendBars).toMatchObject({ default: 5, min: 2, max: 50 });
    expect(inputs.avgBars).toMatchObject({ default: 14, min: 5, max: 100 });
    expect(inputs.dojiBody).toMatchObject({ default: 0.1, min: 0.01, max: 0.3 });
    for (const id of CANDLE_PATTERN_IDS)
      expect(inputs[id]).toMatchObject({ kind: 'bool', default: true });
  });

  it('marks the last candle of each pattern and NaN everywhere else', () => {
    const rows = [...prefix('down'), [99, 99.6, 97, 99.5] as Row, [100, 101, 99, 100.1] as Row];
    const r = compute(CANDLE_PATTERNS, rows);
    expect(r.values.hammer![20]).toBe(1);
    expect(r.values.doji![21]).toBe(1);
    const marked = (id: CandlePatternId) =>
      [...r.values[id]!].flatMap((v, i) => (Number.isNaN(v) ? [] : [i]));
    expect(marked('hammer')).toEqual([20]);
    expect(marked('doji')).toEqual([21]);
    expect(marked('hangingMan')).toEqual([]);
  });

  it('marks the third candle of a three-candle pattern', () => {
    const rows = [
      ...prefix('down'),
      ...(SCENARIOS.find((s) => s.id === 'morningStar')!.rows as Row[]),
      [100, 100.2, 99.8, 100] as Row,
    ];
    const r = compute(CANDLE_PATTERNS, rows);
    expect(r.values.morningStar![22]).toBe(1);
    expect(r.values.morningStar![21]).toBeNaN();
  });

  it('emits NaN for a pattern whose toggle is off', () => {
    const rows = [...prefix('down'), [100, 100.1, 98, 100.05] as Row];
    const on = compute(CANDLE_PATTERNS, rows);
    expect(on.values.dragonflyDoji![20]).toBe(1);
    expect(on.values.doji![20]).toBe(1);
    const off = compute(CANDLE_PATTERNS, rows, { dragonflyDoji: false });
    expect(off.values.dragonflyDoji![20]).toBeNaN();
    expect(off.values.doji![20]).toBe(1);
  });

  it('is NaN on too few bars and on flat bars', () => {
    const r = compute(CANDLE_PATTERNS, [[100, 101, 99, 100.1]]);
    for (const id of CANDLE_PATTERN_IDS) expect(r.values[id]![0]).toBeNaN();
    const flat = compute(
      CANDLE_PATTERNS,
      Array.from({ length: 30 }, (): Row => [100, 100, 100, 100]),
    );
    for (const id of CANDLE_PATTERN_IDS)
      expect([...flat.values[id]!].every(Number.isNaN)).toBe(true);
  });

  it('gives a prefix of the series the same values as the whole series (no look-ahead)', () => {
    const bars = randomBars(300, 5);
    const all = new BarStore();
    all.setAll(bars);
    const full = new IndicatorInstance(CANDLE_PATTERNS, {});
    full.computeAll(all);
    const part = new BarStore();
    part.setAll(slice(bars, 0, 150));
    const head = new IndicatorInstance(CANDLE_PATTERNS, {});
    head.computeAll(part);
    for (const id of CANDLE_PATTERN_IDS)
      expect(Array.from(head.result().values[id]!.subarray(0, 150))).toEqual(
        Array.from(full.result().values[id]!.subarray(0, 150)),
      );
  });
});

describe('Candlestick Signal indicator', () => {
  const engulfingMarubozu: Row[] = [
    [100, 100.2, 98.2, 99],
    [98.8, 101.2, 98.8, 101.2],
  ];

  it('is a pane indicator with a zero line and two column plots', () => {
    expect(CANDLE_SIGNAL.overlay).toBe(false);
    expect(CANDLE_SIGNAL.category).toBe('other');
    expect(CANDLE_SIGNAL.outputs.map((o) => [o.type, o.id])).toEqual([
      ['hline', 'zero'],
      ['plot', 'bullish'],
      ['plot', 'bearish'],
    ]);
    const hline = CANDLE_SIGNAL.outputs[0]!;
    expect(hline.type === 'hline' && hline.value).toBe(0);
    for (const o of CANDLE_SIGNAL.outputs) if (o.type === 'plot') expect(o.kind).toBe('columns');
  });

  it('counts two bullish patterns on one bar and is 0 elsewhere', () => {
    const rows = [...prefix('down'), ...engulfingMarubozu];
    expect(lastBar(rows)).toEqual(
      ['bullishMarubozu', 'bullishEngulfing'].sort(
        (a, b) =>
          CANDLE_PATTERN_IDS.indexOf(a as CandlePatternId) -
          CANDLE_PATTERN_IDS.indexOf(b as CandlePatternId),
      ),
    );
    const r = compute(CANDLE_SIGNAL, rows);
    expect(r.values.bullish![21]).toBe(2);
    expect(r.values.bearish![21]).toBe(0);
    for (let i = 0; i < 21; i++) {
      expect(r.values.bullish![i]).toBe(0);
      expect(r.values.bearish![i]).toBe(0);
    }
  });

  it('counts bearish patterns as a negative number', () => {
    const rows: Row[] = [...prefix('up'), [100, 101.8, 99.8, 101], [101.2, 101.2, 98.8, 98.8]];
    expect(lastBar(rows)).toEqual(['bearishMarubozu', 'bearishEngulfing']);
    const r = compute(CANDLE_SIGNAL, rows);
    expect(r.values.bearish![21]).toBe(-2);
    expect(r.values.bullish![21]).toBe(0);
  });

  it('counts a neutral doji in neither series and a dragonfly only as bullish', () => {
    const doji = compute(CANDLE_SIGNAL, [...prefix('up'), [100.5, 101.6, 99.6, 100.6]]);
    expect(doji.values.bullish![20]).toBe(0);
    expect(doji.values.bearish![20]).toBe(0);
    const dragon = compute(CANDLE_SIGNAL, [...prefix('up'), [100.5, 100.6, 98.5, 100.55]]);
    expect(dragon.values.bullish![20]).toBe(1);
    expect(dragon.values.bearish![20]).toBe(0);
  });

  it('never outputs NaN, even on one bar or flat bars', () => {
    for (const rows of [
      [[100, 101, 99, 100.1]] as Row[],
      Array.from({ length: 30 }, (): Row => [100, 100, 100, 100]),
    ]) {
      const r = compute(CANDLE_SIGNAL, rows);
      for (const id of ['bullish', 'bearish'] as const)
        expect(Array.from(r.values[id]!.subarray(0, r.length)).every((v) => v === 0)).toBe(true);
    }
  });

  it('honours the toggles', () => {
    const rows = [...prefix('down'), ...engulfingMarubozu];
    const r = compute(CANDLE_SIGNAL, rows, { bullishMarubozu: false });
    expect(r.values.bullish![21]).toBe(1);
    const none = compute(CANDLE_SIGNAL, rows, { bullishMarubozu: false, bullishEngulfing: false });
    expect(none.values.bullish![21]).toBe(0);
  });

  it('agrees with Candlestick Patterns on random data', () => {
    const bars = randomBars(400, 11);
    const s = new BarStore();
    s.setAll(bars);
    const pat = new IndicatorInstance(CANDLE_PATTERNS, {});
    const sig = new IndicatorInstance(CANDLE_SIGNAL, {});
    pat.computeAll(s);
    sig.computeAll(s);
    let fired = 0;
    for (let i = 0; i < 400; i++) {
      let bull = 0;
      let bear = 0;
      for (const rule of CANDLE_RULES) {
        if (Number.isNaN(pat.result().values[rule.id]![i]!)) continue;
        if (rule.bias > 0) bull++;
        if (rule.bias < 0) bear--;
      }
      fired += bull - bear;
      expect(sig.result().values.bullish![i]).toBe(bull);
      expect(sig.result().values.bearish![i]).toBe(bear);
    }
    expect(fired).toBeGreaterThan(0);
  });
});
