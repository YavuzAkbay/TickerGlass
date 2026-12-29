# Strategy tester

Test entry and exit rules on the chart's history, without writing code. Open the **Strategy tester**
section in the navigator (flask icon).

The first screen offers ready-made ideas (follow the trend, buy the dip, breakout, momentum, trend
with a safety stop, catch the turn) and **Build my own**. One click on an idea makes a strategy and
shows its result. **New idea** in the ⋯ menu brings the screen back.

An open strategy is written as one sentence with up to three sliders for its main numbers, followed
by two folded rows, **Change the rules** and **Money and costs**. When the section fills the window
these are on the left and the results on the right; docked, they are one column.

The results update by themselves a moment after any change (rules, settings, symbol, interval,
indicators or more history). A test that takes longer than 250 ms is not repeated on its own: a
**Run** button appears instead.

Code: `packages/backtest` (rules, simulation, statistics; pure TypeScript) and
`apps/web/src/backtest` (panel, chart wiring, storage).

## 1. Rules

A strategy has four rules, shown as **Buy when**, **Sell when**, and (behind the **short selling**
switch) **Sell short when** and **Buy back when**: long entry, long exit, short entry, short exit.
Each rule is a list of conditions; with two or more, choose **All** (every condition holds) or **Any**
(at least one holds). A rule without conditions never fires. Switching short selling off removes the
two short rules (switching it on again before leaving the section brings them back).

Conditions:

| Kind     | Reads                                                                        | Same as alerts |
| -------- | ---------------------------------------------------------------------------- | -------------- |
| Compare  | `left` crosses above / crosses below / crosses / is above / is below `right` | yes            |
| Moving   | `left` rises / falls by an amount (or %) within N bars                       | yes            |
| Shows up | an indicator's marker (shape output) is on the bar                           | —              |

`left` and `right` are a price field (close, open, high, low, HL2, HLC3, OHLC4), any line or marker of
**any indicator** (built-in, your own script, or one on the chart), or (for `right`) a constant.
**Add condition** opens a search over all of them, with well-known conditions such as the golden cross
on top; a single candle pattern ("hammer") is found by its name. The sliders button beside an
indicator opens its settings. Crossing semantics are the alert ones
([alerts.md](alerts.md) §2.3): "crosses above" holds on the bar where `left - right` goes from `<= 0` to
`> 0`. A value that is missing on a bar (indicator warm-up) makes the condition false there.

**User scripts work as they are.** Rules read the outputs the chart computed, so any
[user script](user-scripts.md) that plots a line or draws a marker can drive a strategy. A script that
marks entries with a `shape` output is used with **Shows up**.

### Indicators and charts

A condition stores the indicator's type, inputs and output, plus the chart instance it was built on.
On another chart (or after the indicator was re-added) it matches an indicator of the same type with
the same inputs, and reads that one.

An indicator that is not on the chart is computed by the tester, with the same code and over the same
bars as the chart would, so the numbers are identical and the chart stays as it is. One that needs
more than the chart's bars (another timeframe, a second symbol, statements, options data, a user
script) runs in an indicator worker of its own, without being drawn (`backtest/background.ts`). When
such data does not exist for the symbol, the panel says why instead of showing a result.

Volume profiles and the expected move cone have no single value per bar, so rules cannot read them;
the search lists them as not testable. Indicators that rewrite their past values (ZigZag, regression
channel, swing Fibonacci, chart patterns) can be used, with a warning: the test then knows more than
a trader did.

## 2. Settings

| Setting         | Default         | Meaning                                                                |
| --------------- | --------------- | ---------------------------------------------------------------------- |
| Initial capital | 10,000          | Starting equity                                                        |
| Order size      | 100 % of equity | % of equity, a fixed number of units, or a fixed cash amount per entry |
| Fractional      | off             | Off: whole units (rounded down). The ready-made ideas turn it on       |
| Commission      | 0.05 % of value | % of the order value, a fixed amount per order, or an amount per unit  |
| Slippage %      | 0               | Adverse: buys fill higher, sells lower (market and stop fills)         |
| Fill at         | Next bar open   | Or the signal bar's close                                              |
| Stop loss %     | 0 (off)         | From the entry price                                                   |
| Take profit %   | 0 (off)         | From the entry price                                                   |

## 3. Simulation

- Rules are evaluated on each bar's **close**. With _next bar open_ the order fills at the next bar's
  open; with _signal bar close_ it fills at that close. A rule never sees a later bar.
- **One position at a time.** While long: a short entry signal reverses (closes the long, opens a
  short); otherwise a long exit closes it. Short mirrors this. While flat, a long and a short entry on
  the same bar cancel out (nothing happens).
- **Stops and targets** are checked inside every bar after the fill (with _next bar open_, from the
  entry bar itself). A gap through the level fills at the open. When one bar touches both the stop and
  the target, the stop counts (the order inside a bar is unknown; this is the conservative choice).
  Targets fill at the level without slippage.
- **Prices**: Heikin Ashi charts evaluate rules on what the chart shows, but fill at the real OHLC.
  Renko, Kagi, Point & Figure, Line break and Range charts are refused: their bars are not time bars.
- A position still open at the last bar is reported as an **open trade** at the last close. It counts
  in equity, drawdown and _Open P&L_, not in the closed-trade statistics.

## 4. Report

From the top:

- what you would have made or lost, and whether holding the symbol would have done better. Both use
  the total return (net profit plus open P&L) against buy & hold on the starting money;
- your rule against holding (the starting money put into the first close), on the bar dates;
- **Trades**, **Winning trades**, **Worst drop** (max drawdown) and **Time invested**; press a name
  for what it means. A warning appears below five closed trades;
- **Each trade**: one bar per trade, up or down by its result, oldest first. Hover or the arrow keys
  describe a trade;
- **More detail**: every figure, the drop from the high point, and the trade list (newest first, last
  300). The figures are net profit (closed trades) and %, buy & hold %, max drawdown (on the
  bar-by-bar mark-to-market equity, amount and % of the peak), profit factor (gross profit / gross
  loss), long / short, win rate, average trade / win / loss, payoff ratio, largest win / loss, open
  P&L, CAGR, Sharpe and Sortino (per-bar equity returns, annualised by the number of bars per year in
  the data, risk-free rate 0), exposure (% of bars in a position), average bars in a trade, longest
  winning / losing streak, commission paid, final equity.

A click on a trade jumps the chart to it. Entries are arrows on the chart (up for long, down for
short), exits are dots at the exit price, coloured by the trade's result (newest 400 trades). The
markers disappear when the chart loads another symbol or interval, until the test runs again.

## 5. Storage

Strategies are a synced user setting (`backtest.strategies`): they follow you to other browsers and are
part of **Settings → Server → Download backup**. The selected strategy and the last report are kept in
the browser only.

## 6. Limits

- The test runs on the bars loaded on the chart. Scroll back (or pick a longer range) to load more
  history first; intraday history depends on the provider ([LIMITATIONS.md](LIMITATIONS.md)).
- No pyramiding, partial exits, trailing stops or limit entries yet.
- Up to 16 conditions per rule, 200 strategies.
- Planned: input optimisation, a run over a whole watchlist, and server-side runs.
