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
- **Quick-trade line** (Holdings and Activity): type one line and press Enter. The preview under it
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

## 4. Holdings

Total value with today's change, then unrealized and realized P&L, total return, dividends, the
invested amount and cash. One row per position: value and day change, quantity at average cost,
unrealized P&L, and a hairline showing its weight. Sort by value, day change, P&L or name (the
choice is remembered); a filter box appears above ten positions. Click a row to open the symbol on
the chart. Fully sold symbols are listed under **Closed positions** with their realized P&L.

The eye button blurs every amount (percentages stay visible), e.g. for screen sharing.

Activity is grouped by month with the month's net cash flow. Filter by symbol and by type (Buys,
Sells, Income, Cash, Other); imports and their **Undo** sit in a collapsed **Imports** section.

### On the chart

With **Show trades on chart** (portfolio menu, or Settings → Events → Portfolio) the chart of a
symbol you hold shows an arrow per buy and sell of the active portfolio and a dotted line at the
open position's average cost. Clicking an arrow opens that transaction. The symbol card shows the
held quantity and its gain since the average cost.

The day change uses the previous close for all shares, including shares bought today.

## 5. Performance

A time-weighted return (TWR) of the portfolio against the benchmark over 1M / 3M / YTD / 1Y / All,
from daily closes, with max drawdown.

- With deposits and withdrawals recorded, value = holdings + cash, and deposits and withdrawals are
  the external flows.
- Without them, value = holdings (+ income received), and buys and sells are the flows.
- Deposits and buys count as invested from the start of their day. Withdrawals and sells count at
  the end of it.
- If the recorded cash goes clearly negative (deposits are missing from the history), the tab falls
  back to the holdings-only method and says so.

Record every split. Charts use split-adjusted closes, so a missing split shows up as a jump.

### Risk metrics

Under the stats, a **Risk** group is computed on the selected range from the daily returns of the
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

### Correlation

The collapsible **Correlation of holdings** section (closed by default, loaded only when opened)
shows a matrix of the Pearson correlation of daily returns between your open holdings, coloured
red (-1) through grey (0) to green (+1). Pick a 3M, 6M or 1Y lookback; the average pairwise
correlation is shown beside it.

- Only the 10 largest holdings by current value are included (a note says when there are more).
- Each pair uses the days both symbols have a return, and needs at least 20 of them; otherwise the
  cell is "–". A symbol with no price history is listed in a note.
- Correlation uses price returns in each symbol's own currency, so it ignores exchange-rate moves.

## 6. Allocation

The Allocation tab shows how the portfolio is spread, as a donut and a legend with a weight bar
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

## 7. Journal

A journal entry can link to a buy and holds a setup, tags, the initial stop, a note and a chart
screenshot (**Attach chart** captures the active chart). Filter the list by tag or setup.

**R-multiple** = realized P&L of the shares opened by the linked buy ÷ (shares × |entry − stop|),
using FIFO matching whatever cost method the portfolio uses. Stops are adjusted for later splits. You
can type your own R to override it.

Journal notes are stored as notes of kind `journal`, so they don't show in the Notes panel. Deleting
an entry deletes its note and screenshot.

## 8. Storage and backups

Portfolios, transactions, journal entries and screenshots are server tables. They are included in
**Settings → Export** bundles (screenshots as base64) and in the whole-database backup. Big bundles
with many screenshots may need a higher request-body limit on your reverse proxy. Transaction imports
are capped at 20 000 rows and 32 MB per request.
