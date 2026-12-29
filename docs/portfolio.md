# Portfolio and trade journal

Track holdings, cost basis, P&L, dividends and performance against a benchmark, and keep a journal of
your trades. Open the **Portfolio** section in the navigator (briefcase icon) and create a portfolio.

Code: `packages/portfolio` (ledger, valuation, performance, R-multiples, broker CSV parsers; pure
TypeScript), `apps/web/src/portfolio` (panel), `api/src/tickerglass_api/routes/portfolio.py` (storage).
Design note: [design/portfolio.md](design/portfolio.md).

## 1. Portfolios

Each portfolio has a name, a **base currency** (picked from a list; totals are shown in it), a
**benchmark** symbol (default `SPY`, can be empty; searched and checked like the trade symbol) and a **cost method**:

- **FIFO**: sells close the oldest lots first.
- **Average**: one pooled cost per symbol.

Changing the cost method only changes the numbers shown. Nothing stored is rewritten.

## 2. Transactions (Activity tab)

| Kind               | Fields                         | Cash effect                    |
| ------------------ | ------------------------------ | ------------------------------ |
| Buy                | symbol, quantity, price, fee   | −(quantity × price + fee)      |
| Sell               | symbol, quantity, price, fee   | +(quantity × price − fee)      |
| Dividend           | symbol, gross amount, withheld | +(amount − withheld)           |
| Split              | symbol, ratio                  | none (4 = 4-for-1, 0.1 = 1:10) |
| Fee                | amount, optional symbol        | −amount                        |
| Interest           | amount, withheld               | +(amount − withheld)           |
| Deposit / Withdraw | amount                         | ±amount                        |

Every transaction keeps its own currency. Totals are converted to the base currency at the current
FX rate (`EURUSD=X`-style quotes). A row whose currency has no FX quote is flagged and left out of
the totals. Quotes in pence or cents (`GBp`, `ZAc`, `ILA`) are converted to the major unit
automatically.

Holdings are long-only. If you sell more than you hold (common when an export starts after your first
buy), the position is clamped to zero and a warning appears. Cash still gets the full proceeds, so it
matches your broker.

**Log trade for current symbol** (command palette) opens a buy form prefilled with the chart's symbol
and its live price.

### Adding transactions quickly

- **Add** (top of the panel, or `N` while the panel has focus) opens the form on any tab. The type is
  a row of pills (Buy, Sell, Dividend, Deposit, More). The symbol field suggests tickers while you
  type (the same list as the chart's symbol search) and confirms the pick with its name, exchange
  and currency; a ticker the data provider does not know is flagged and cannot be saved. The
  currency is picked from a list and follows the symbol (the held position's currency, else the quote's) until you change it.
  Chips fill in the **Last** price, the **Max** quantity of a sell, and **Now** / **Yesterday** for
  the date. A total line shows the cost, proceeds or net income. **Add & new** (Shift+Enter) saves
  and keeps the form open with the same type, symbol, currency and date.
- **Quick-trade line** (on top of Holdings and Activity; at full width, the side column): type one line and press Enter. The preview under it
  shows what will be saved; Tab opens the full form with the line filled in instead. The saved row
  can be undone from the toast.

| Line                               | Saves                                        |
| ---------------------------------- | -------------------------------------------- |
| `buy 10 aapl 182.5 fee 1`          | buy; without a price the live quote is used  |
| `sell all nvda`                    | sell of the whole position at the live price |
| `div aapl 12.40 tax 1.8`           | dividend with withholding tax                |
| `deposit 5000 eur`, `withdraw 200` | cash in / out                                |
| `split nvda 10`, `split x 1:10`    | split                                        |
| `fee 4.5`, `interest 3.2`          | account fee / interest                       |

While you type the ticker the line suggests matches (arrows + Enter or Tab pick one); an unknown
ticker is flagged and Enter does not save. Aliases: `b`, `s`, `d`, `dep`, `wd`, `int`. Add `yesterday` or a date like `2026-12-01` to
backdate. Prices may be written `@182.5` or `$182.5`.

- **Row actions**: hover a position for Buy more / Sell / more, or right-click (long-press on
  touch) for Open chart, Buy more, Sell, Close position, Add dividend, Show transactions and New
  journal entry. Activity rows have Edit, Duplicate and Delete.

## 3. Importing broker CSVs

**Activity → Import CSV**: pick a file. The broker is detected automatically, and you can override it.
Before anything is written you see a preview, the parser's warnings, and a dry run. Supported formats:

| Broker      | File                                    | Notes                                                                       |
| ----------- | --------------------------------------- | --------------------------------------------------------------------------- |
| IBKR        | Flex Query CSV (Trades, Cash)           | stocks only; options, futures and FX trades are skipped with a warning      |
| Schwab      | Transactions export                     | splits only when the description states the ratio; otherwise add it by hand |
| DEGIRO      | Transactions.csv, Account.csv           | symbols are ISINs (rename to tickers to get prices)                         |
| Trading 212 | History export                          | UK tickers usually need a `.L` suffix for quotes                            |
| Generic     | any CSV with date/type/symbol/qty/price | columns matched by name; set date order and decimal mark when asked         |

The broker mappers are best-effort and have not been verified against every export version. Check the
preview, and please report files that parse wrongly.

**Re-importing is safe.** Every imported row gets a stable id built from the broker's own id or
from the raw cells. Rows you already imported are skipped, so overlapping exports don't create
duplicates. Each import is a batch: **Imports → Undo** removes exactly that batch. Withholding tax
arrives as a separate fee row.

### Broker sync (optional)

**Broker sync…** in the portfolio menu fetches transactions from Alpaca (API key) or IBKR (Flex token
and query id) instead of a CSV file. It is an extra: CSV import keeps working without any broker API.

- **Read-only.** TickerGlass only calls read endpoints and never places orders. Alpaca keys can
  trade, so treat them as secrets.
- **Direct.** Your server talks to `api.alpaca.markets` / `paper-api.alpaca.markets` or
  `*.interactivebrokers.com`, with no service in between, and only for connections you add.
- **Encrypted at rest** (AES-256-GCM) and never sent back to the browser. The key is
  `BROKER_SECRET_KEY` (`openssl rand -base64 32`), else derived from `AUTH_SECRET`, else a
  `.broker_key` file next to the SQLite database. PostgreSQL without `AUTH_SECRET` needs
  `BROKER_SECRET_KEY`. If the key changes, enter the credentials again.
- **Paced.** Alpaca pages and IBKR status checks are spaced out, and a connection whose broker
  reports too many requests is left alone for 10 minutes.
- **Automatic sync** runs every `BROKER_SYNC_INTERVAL_HOURS` (default 12, 0 = never), only for
  connections with auto-sync on. Connections are not part of **Settings → Export**.

## 4. Holdings

Above the holdings, and only on this tab: total value, today's change and the unrealized gain, then
total return, realized P&L, dividends, the invested amount and cash. The value curve follows, over
1M / 3M / YTD / 1Y / All. Its dashed line is the same money put into the
benchmark: it starts at the same value and receives the same deposits and withdrawals (the same
buys and sells when no cash is recorded).

The tabs are **Holdings**, **Income**, **Activity**, **Performance**, **Analysis** and **Journal**.
When the panel is too narrow for all six, the tab row scrolls sideways.

Docked beside the chart, each position is two lines: value and day change, quantity at average cost,
unrealized P&L, and a hairline showing its weight. Expanded to full width, Holdings is a table with
shares, average, last, value, gain, weight and today, plus the cash. Sort by value, day change, P&L
or name (the choice is remembered); a filter box appears above ten positions. Click a row to open
the symbol on the chart. Fully sold symbols are listed under **Closed positions** with their
realized P&L.

With rebalance targets per holding, the weight is measured against the whole portfolio (cash
included) and drawn on a gauge around the target. **Show trades to target** adds what to buy or sell
to get back, using the Rebalance mode and fractional setting; press a trade to open it in the
transaction form. Without targets the weight is the share of the holdings, and **Set targets** opens
Rebalance. With sector targets the gauges appear under **By sector** instead.

Beside the table (below the positions when docked): **What moved it today**, in money per holding,
and the split **By sector**. At full width the quick-trade line sits on top of that column.

The eye button blurs every amount (percentages stay visible), e.g. for screen sharing.

Activity is grouped by month with the month's net cash flow. Filter by symbol and by type (Buys,
Sells, Income, Cash, Other); imports and their **Undo** sit in a collapsed **Imports** section. A
journal entry linked to a trade shows under it with the start of its note; a buy or sell without one
offers **Add note** (also in the row's menu).

### On the chart

With **Show trades on chart** (portfolio menu, or Settings → Events → Portfolio) the chart of a
symbol you hold shows an arrow per buy and sell of the active portfolio and a dotted line at the
open position's average cost. Clicking an arrow opens that transaction. The symbol card shows the
held quantity and its gain since the average cost.

The day change uses the previous close for all shares, including shares bought today.

### Income tab

Dividends received and an estimate of the next 12 months. Every figure is before withholding tax
(gross) unless it says net; the withholding total and a net estimate are shown on their own.

- **Received** comes from your logged dividends, in the base currency at the exchange rate of the
  payment day. A day with no rate falls back to today's rate (a note counts those); dividends with
  no rate at all are left out (also counted). Stats: last 12 months, this year, all time and total
  withholding tax. Months and years are your local calendar. A note says when the last-12-months
  figure includes sold positions that the table no longer lists.
- **Bars** show the last 12 months and the 12 months ahead (or whole years), with the year at each
  January, a dashed "now" divider and the largest bar as a gridline. Received is solid, the
  forecast hatched. Hover a bar for its month. Screen readers get the figures as a table; with
  Hide amounts on, the table and the amounts in the chart's name are left out.
- **Forecast** ("last year repeats"): every ex-dividend date of the last 365 days is projected one
  year ahead, paying that dividend times the shares you hold now (the provider's amounts are
  split-adjusted, so log splits in the ledger), at today's exchange rate. The net estimate applies
  each holding's own past withholding share (none logged, none assumed). It cannot tell special
  dividends from regular ones, and ignores cuts, raises and new holdings. It follows ex-dividend
  dates while received follows pay dates, so a dividend between its ex-date and pay date can be
  missing from both for a few weeks.
- Dividend history is fetched only while this section is open; a failed request is retried after a
  minute (three tries) and named in a note. Pence-quoted listings (LSE) are scaled like prices; the
  forecast waits for the quote's currency before showing such a holding.
- **By holding**: received in the last 12 months, next 12 months, yield on cost (next 12 months
  over the cost basis) and current yield (over the market value). Hide amounts keeps the yields.
  Holdings with no dividend in the last year are listed below.

## 5. Performance

The Performance tab shows returns in percent, from the same daily history as the value curve.

A time-weighted return (TWR) of the portfolio against the benchmark over 1M / 3M / YTD / 1Y / All,
from daily closes. The return leads, with the benchmark's and the difference beside it; the chart
starts both lines at 0%.

- With deposits and withdrawals recorded, value = holdings + cash, and deposits and withdrawals are
  the external flows.
- Without them, value = holdings (+ income received), and buys and sells are the flows.
- Deposits and buys count as invested from the start of their day. Withdrawals and sells count at
  the end of it.
- If the recorded cash goes clearly negative (deposits are missing from the history), the tab falls
  back to the holdings-only method and says so.

Record every split. Charts use split-adjusted closes, so a missing split shows up as a jump.

### Risk metrics

Under the chart, a **Risk** list (biggest fall and the figures below, each with a line saying what it
means) is computed on the selected range from the daily returns of the
TWR series (ratios of consecutive growth factors, so deposits and withdrawals do not count).

- **Volatility**: sample standard deviation of the daily returns, annualised by the square root of
  the periods per year. Periods per year is read from the series itself (returns divided by the
  years spanned), so a stock-only portfolio scales by about 252 and one with crypto by about 365.
- **Beta**: covariance of the portfolio and benchmark daily returns divided by the benchmark's
  variance, on days both have a value. Shown only with a benchmark.
- **Sharpe**: (mean return minus the per-period risk-free rate) divided by the standard
  deviation, times the square root of the periods per year.
- **Sortino**: the same numerator over the downside deviation, the root mean square of the
  returns below the risk-free rate (all periods in the denominator).
- **Risk-free rate**: annual percent, default 0, editable under the figures and remembered in this
  browser; spread evenly over the periods.
- Fewer than 20 returns in the range, or no variation, shows "—". Short ranges (1M) therefore
  often show no risk figures. Max drawdown stays in the stats above.

## 6. Analysis

The Analysis tab holds analysis sections behind a picker at its top: **Allocation**, **Correlation**, **Rebalance** and **Gains**.
The choice (and the Income tab's month/year toggle, the Rebalance mode, the Gains settings) is remembered in this browser. An older saved
"Allocation" tab opens Analysis.

### Allocation

The Allocation section shows how the portfolio is spread, as a donut and a legend with a weight bar
per slice. Group by holding, sector, industry, country, currency or asset class; "Include cash"
adds the cash balances (one slice, or per currency when grouping by currency). Only the eight
largest slices get their own colour, the rest fold into "Other".

- Values are the live base-currency market values. Positions with no price or exchange rate are
  left out and counted in a note under the list.
- Sector and industry come from the screener snapshot, falling back to the fundamentals data for
  symbols it does not cover; asset class comes from the symbol's provider type. Anything unknown
  is "Unclassified" until it loads.
- Country is the _listing_ country, read from the symbol suffix (`.L` United Kingdom, `.DE`
  Germany, no suffix United States, `-USD` Crypto). It is where the symbol trades, not where the
  company is based.
- A red banner lists every holding above the holding limit (default 20 %) and every sector above
  the sector limit (default 40 %), as a share of the whole portfolio including cash, whatever the
  "Include cash" toggle says (short positions and overdrawn cash are left out; 0 turns a limit
  off). Both limits
  are editable at the bottom of the tab and, like the grouping and the cash toggle, are remembered
  in this browser.
- Hide amounts blurs the money figures; weights stay visible.

### Correlation

The **Correlation of holdings** section of Analysis (loaded only when opened)
shows a matrix of the Pearson correlation of daily returns between your open holdings, coloured
red (-1) through grey (0) to green (+1). Pick a 3M, 6M or 1Y lookback; the average pairwise
correlation is shown beside it.

- Only the 10 largest holdings by current value are included (a note says when there are more).
- Each pair uses the days both symbols have a return, and needs at least 20 of them; otherwise the
  cell is "–". A symbol with no price history is listed in a note.
- Correlation uses price returns in each symbol's own currency, so it ignores exchange-rate moves.

### Rebalance

Set target weights for the portfolio and get the buy/sell list that restores them. Nothing is
executed: each line has a **Draft** button that opens the transaction form with the side, symbol,
shares and price filled in.

- **Targets** are percents of the whole portfolio and are saved on the portfolio (they follow it
  to other devices and into backups and the JSON export). Pick **Holding** (per symbol) or
  **Sector** (per sector, from the same classification as Allocation) as the level; each level keeps
  its own rows until you save, and the saved targets use the level they were saved with. **Use
  current weights** fills the rows from what you hold now (rounded down to 0.1). The cash target is
  implicit: 100 minus the sum, shown under the rows. Weights adding up to more than 100, a blank
  or out-of-range value, or more than 200 rows block **Save targets**; "Unsaved changes" shows
  while the rows differ from what is stored, with a **Discard** button. The unsaved rows are kept
  while the app is open (switching sections or portfolios, renaming) and dropped on save or
  discard. Removing every row and saving clears the targets. If the portfolio changed elsewhere
  meanwhile, the save is refused, the portfolio reloads and your edits stay, marked as older than
  the stored version; saving again replaces the stored targets. Symbols are upper-cased and names
  trimmed; blanks, control characters and duplicates are refused. Without any target row there is
  no trade list, only a hint.
- **Drift band** (0 to 50 points, saved with the targets): a line whose current weight is within
  the band of its target is listed but not traded.
- **Full rebalance**: total = positions + cash + the optional **New deposit**; every line moves to
  total x its target. Holdings with no target are sold entirely. **New cash only**: nothing is sold;
  the cash above the cash target (cash + deposit - cash target) is spread over the underweight
  lines in proportion to how far under they are, and never past a target. If there is nothing above
  the cash target there are no trades.
- **Sector level** splits a sector's trade over its holdings by their current size. A sector
  target with no holding is shown as "nothing to buy" (the tool does not pick stocks for you);
  in new-cash mode its share goes to the other lines. A symbol target you do not hold is listed with
  an amount only, since there is no price to size it.
- **Shares** are the amount converted into the holding's own currency at the live rate and divided
  by the last price. Whole shares by default (buys round down, sells round up, so the rounding
  keeps cash at or above the target); **Fractional shares** allows fractions (6 places); crypto is
  always fractional. The cash the rounding leaves is shown. Holdings with no price or rate are
  left out and named.
- The table shows drift in percentage points (**Drift (pp)**). In a full rebalance, holdings that
  have no target are listed above the table as "will be sold". Cash in a currency with no
  exchange rate is left out of the plan and named. Targets for symbols you do not hold are counted
  as spent in the cash after the trades.
- Weights and drift are measured against positions + cash + deposit, so a deposit shows up as
  cash being overweight. Hide amounts keeps the percentages.
- API: a portfolio carries `targets` (`{level, weights, bandPct}` or null). `PUT /api/portfolios/{id}`
  keeps the stored targets when the field is absent and clears them on an explicit null. Importing a
  bundle merges the same way: a portfolio entry with `targets` (null included) overwrites, one
  without the key (a bundle from before targets existed) keeps what is stored.

### Gains

The Gains section is a realized gains report for one tax year, from your sells.

- One line per bought lot a sale used, following the portfolio's cost method (FIFO or average
  cost). The sale's net proceeds (after the sell fee) are split across the lots by quantity, and
  each lot's cost includes its buy fee. Positions you still hold are not in it.
- The year picker lists the tax years with sales, newest first. Totals show proceeds, cost,
  realized gain and the short-term and long-term parts, in the base currency. A currency that
  differs from the base also gets its gain in its own currency.
- **Term**: a lot is long term when it is sold more than one calendar year after the day it was
  bought (a lot sold exactly one year later is short term; 29 Feb counts as 28 Feb the next
  year). Set **Holding period split** to **None** to drop the split.
- **Tax year**: the calendar year by default. Set **Tax year starts** to another month and day
  (for example 6 April) and the year is named after the year it starts in (2025/26). Dates use
  your local time.
- Base-currency amounts use the exchange rate of the buy day for the cost and of the sale day
  for the proceeds. A line with no rate for those days uses today's rate and is counted in a
  note; a line with no rate at all is left out of the base totals and counted.
- Sells with nothing held (shorts) and sells in another currency than the position are not in
  the ledger's lots, so they are not in the report; a sell larger than the position reports only
  the held part. A note shows how many transactions are affected.
- **Export CSV** saves the selected year (all lines, own-currency and base amounts, ISO dates)
  as `tickerglass-gains-<portfolio>-<year>.csv`. Nothing leaves your machine. The `quantity_split_adjusted`
  column is in today's share count: a later split scales the quantity of earlier lots, so it can
  differ from the number you typed. While exchange-rate history is still loading, Export is
  disabled; if it failed, lines in another currency use today's rate and carry `fx_flag` `live`.
- Wash sales and country-specific rules are not applied. Informational only, not tax advice.

## 7. Journal

A journal entry can link to a buy and holds a setup, tags, the initial stop, a note and a chart
screenshot (**Attach chart** captures the active chart). Filter the list by tag or setup.

**R-multiple** = realized P&L of the shares opened by the linked buy ÷ (shares × |entry − stop|),
using FIFO matching whatever cost method the portfolio uses. Stops are adjusted for later splits. You
can type your own R to override it.

Journal notes are stored as notes of kind `journal`, so they don't show in the Notes panel. Deleting
an entry deletes its note and screenshot.

### Trade plans

An entry can also be a plan made from a position drawing, with side, entry, stop, target and quantity,
that you later mark as filled or cancelled. See [position sizing and trade plans](position-sizing.md#plan-a-trade).

### Stats

**List · Stats** at the top of the tab switches to statistics over your closed trades:

- **Overall:** trades, win rate, expectancy (average R), profit factor and total P&L.
- **Groups:** by setup, tag, weekday of the buy, time held and side. Groups under five trades are
  marked "few trades".
- **Discipline:** entries with a stop, plans planned / filled / cancelled, losses below −1.2R, the
  longest losing streak, and the average hold of winners and losers.

The scope is **Journaled trades** (buys linked to an entry) or **All closed trades**. One trade is one
buy with everything sold from it, matched by FIFO. Open and partly closed trades are counted but not
scored. Short entries count only when you typed their R.

### Coach

**Coach me** below the stats asks an AI model which patterns it sees in these numbers; you can then ask
follow-ups. It needs [Ask AI](ai.md#one-click-reviews) to be set up. The statistics are computed by
TickerGlass, and the model only explains them.

## 8. Storage and backups

Portfolios, transactions, journal entries and screenshots are server tables. They are included in
**Settings → Export** bundles (screenshots as base64) and in the whole-database backup. Big bundles
with many screenshots may need a higher request-body limit on your reverse proxy. Transaction imports
are capped at 20 000 rows and 32 MB per request.
