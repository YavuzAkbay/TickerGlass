# A3: Candlestick pattern recognition

Roadmap v3 item A3. Two built-in indicators over one detector:

- **`candle-patterns`** (overlay): labelled markers on the price chart, one shape output per
  pattern. Shape outputs are signals for the strategy tester ("fires" when the shape is drawn).
- **`candle-signal`** (own pane): two plot outputs, `bullish` (count of bullish patterns on the bar,
  columns) and `bearish` (minus the count of bearish patterns). Alerts only accept plot outputs
  (`packages/alerts/src/validate.ts` `isPlot`), so this is what an alert reads: "bullish greater
  than 0". Values are 0, never NaN, on bars with no pattern. A zero hline is drawn.

Both use the same inputs and the same detector (`builtins/candle-core.ts`, pure functions, no
state). Neither repaints: a pattern is decided from bars up to and including bar `i`, and is
marked on bar `i`, the last candle of the pattern. (On the forming bar it can change until the bar
closes, like any indicator; alerts should use "once per bar close".)

## Inputs (shared)

| id            | kind  | default | meaning                                                         |
| ------------- | ----- | ------- | --------------------------------------------------------------- |
| `trendBars`   | int   | 5       | 2..50. Trend context lookback, see below.                       |
| `avgBars`     | int   | 14      | 5..100. Bars for the average body / range ("long" and "small"). |
| `dojiBody`    | float | 0.1     | 0.01..0.3. A doji's body is at most this share of its range.    |
| one bool each | bool  | true    | a toggle per pattern (labelled with the pattern's name).        |

## Definitions

Notation for candle `k` bars back from `i` (`k = 0` is bar `i`): `o, h, l, c`; `range = h - l`;
`body = |c - o|`; `upper = h - max(o, c)`; `lower = min(o, c) - l`; bullish = `c > o`, bearish =
`c < o`. `avgBody` and `avgRange` are the means of `body` and `range` over the `avgBars` bars
before the pattern's first candle (need at least `avgBars` bars; fewer = no pattern). A candle with
`range == 0` is never part of a pattern. "Long" = `body >= avgBody`; "small" = `body < avgBody`.

Trend context, measured on the bar just before the pattern's first candle, `j`: downtrend when
`close[j] < close[j - trendBars]`, uptrend when `close[j] > close[j - trendBars]`. Patterns that
need a context are not marked without it (and with fewer than `trendBars + 1` bars before).

**One candle** (first candle = bar `i`):

- `doji` (neutral, above bar): `body <= dojiBody * range`.
- `dragonflyDoji` (bullish): doji with `upper <= 0.1 * range` and `lower >= 0.6 * range`. A
  dragonfly is also a doji; both are marked.
- `gravestoneDoji` (bearish): doji with `lower <= 0.1 * range` and `upper >= 0.6 * range`.
- `hammer` (bullish, downtrend): `lower >= 2 * body`, `upper <= 0.1 * range`, `body > 0`,
  not a doji.
- `hangingMan` (bearish, uptrend): same shape as the hammer.
- `invertedHammer` (bullish, downtrend): `upper >= 2 * body`, `lower <= 0.1 * range`, `body > 0`,
  not a doji.
- `shootingStar` (bearish, uptrend): same shape as the inverted hammer.
- `bullishMarubozu` / `bearishMarubozu`: `body >= 0.95 * range` and `body >= avgBody`, bullish /
  bearish candle. No trend context.

**Two candles** (`p` = bar `i-1`, `c` = bar `i`; first candle is `p`):

- `bullishEngulfing` (downtrend): `p` bearish, `c` bullish, `c.o <= p.c` and `c.c >= p.o`, and
  `c.body > p.body`.
- `bearishEngulfing` (uptrend): `p` bullish, `c` bearish, `c.o >= p.c` and `c.c <= p.o`, and
  `c.body > p.body`.
- `bullishHarami` (downtrend): `p` bearish and long, `c` bullish, `c.body < p.body`, and both
  `c.o` and `c.c` inside `[p.c, p.o]` (inclusive).
- `bearishHarami` (uptrend): mirror: `p` bullish and long, `c` bearish, inside `[p.o, p.c]`.
- `piercingLine` (downtrend): `p` bearish and long, `c` bullish, `c.o < p.c` and
  `c.c > (p.o + p.c) / 2` and `c.c < p.o`.
- `darkCloudCover` (uptrend): `p` bullish and long, `c` bearish, `c.o > p.c` and
  `c.c < (p.o + p.c) / 2` and `c.c > p.o`.
- `tweezerBottom` (downtrend): `p` bearish, `c` bullish, `|c.l - p.l| <= 0.1 * avgRange`.
- `tweezerTop` (uptrend): `p` bullish, `c` bearish, `|c.h - p.h| <= 0.1 * avgRange`.

**Three candles** (`a` = bar `i-2`, `b` = bar `i-1`, `c` = bar `i`; first candle is `a`):

- `morningStar` (bullish, downtrend): `a` bearish and long; `b` small body (`b.body < avgBody`)
  with `max(b.o, b.c) < a.c` (gaps down from the body of `a`, bodies only); `c` bullish with
  `c.c > (a.o + a.c) / 2`.
- `eveningStar` (bearish, uptrend): mirror: `a` bullish and long; `b` small with
  `min(b.o, b.c) > a.c`; `c` bearish with `c.c < (a.o + a.c) / 2`.
- `threeWhiteSoldiers` (bullish, downtrend): three bullish candles, each `c.c > prev.c`, each open
  inside the previous body (`prev.o <= o <= prev.c`), each long, each `upper <= 0.3 * body`.
- `threeBlackCrows` (bearish, uptrend): mirror: three bearish, each close lower, each open inside
  the previous body (`prev.c <= o <= prev.o`), each long, each `lower <= 0.3 * body`.

## Output ids and labels

Shape ids are the camelCase ids above. Bullish patterns: `labelUp`, `belowBar`, jade; bearish:
`labelDown`, `aboveBar`, coral; `doji`: `labelDown`, `aboveBar`, neutral grey (`--muted` tone as
the other neutral shapes use). `size: 'small'`. Label text is short: Doji, Dragonfly, Gravestone,
Hammer, Hanging Man, Inv. Hammer, Shooting Star, Marubozu (bull / bear), Engulfing (bull / bear),
Harami (bull / bear), Piercing, Dark Cloud, Tweezer Btm, Tweezer Top, Morning Star, Evening Star,
3 Soldiers, 3 Crows. Use the repo's existing colour constants (see `chart-patterns.ts`).
Disabled patterns (toggle off) emit NaN.

## Tests and docs

- Unit tests with hand-built bars for every pattern: one positive, one negative that breaks a
  single condition (wrong trend, body too big, no gap...), and the edge cases (range 0, too few
  bars, toggles). Test the detector directly and through both indicators.
- `candle-signal`: counts on a bar with two patterns; 0 elsewhere; bullish positive, bearish
  negative; neutral doji counted in neither.
- Golden case (required for every built-in): a Python re-implementation of the rules above in
  the golden scripts, following their convention, so the TS detector is cross-checked.
- `docs/indicators.md`: a "Candlestick patterns" section with the table of definitions and the
  alert / strategy recipe. README "85+" stays true.
- `test/fixtures`: `sparse: true` for both ids (markers are sparse).

## Later

More patterns (three inside, kickers, abandoned baby, belt hold), pattern statistics (how often a
pattern was followed by a rise on this symbol), a pattern scan in the screener.
