# Roadmap v4: "beyond the paywall"

Goal: after [roadmap v3](roadmap-v3.md) closed the TradingView paywall gaps, v4 targets what
dedicated research and portfolio tools sell: portfolio analytics (Koyfin, Sharesight, Ghostfolio),
market breadth and rotation (Finviz, StockCharts), free SEC filing data, a daily digest, a smoother
trade workflow, more AI help and a phone layout. Same rules as [roadmap v2](roadmap-v2.md): one
item at a time, a short design note before code, tests with each item.

Status legend: `todo` · `design` · `wip` · `done` · `dropped`.

Checked absent in the code on 2026-12-15: rebalancing, dividend income forecast, RRG, breadth
series, insider/13F data, daily digest, position-size calculator, broker sync.
Considered and skipped: auto trendlines / auto S-R / MTF confluence panel ("auto technicals").

---

## D0 Housekeeping

### D0a nginx body limits — `done` 2026-12-15

The web image's nginx kept its 1 MiB default on `/api/`, which broke layout saves over 1 MiB
(API allows 2 MB), journal screenshots (5 MB), portfolio CSV import (32 MiB), `/api/import` and
backup restore upload. `/api/` now allows 64 MiB (the API enforces each route's own cap) and
`/api/backups/restore/upload` has no nginx limit and no request buffering (the API streams it and
enforces `BACKUP_UPLOAD_MAX_MB`). Validated with `nginx -t` on `nginx:alpine`.

---

## D1 Portfolio analytics

Reuse `packages/portfolio` (ledger, TWR), the fundamentals API and the screener snapshot (sector,
country fields). All math client-side, like the rest of the portfolio.

### D1a Allocation and exposure — `done` 2026-12-15

Donuts / bars by holding, sector, industry, country, currency and asset class; concentration
warnings (single holding or sector above a threshold).

Design note (2026-12-15):

- New `allocation` tab in the portfolio panel, after `performance`. Dimension picker (holding,
  sector, industry, country, currency, asset class) as a `wl-seg`, "include cash" toggle.
- Values are `ValuationRow.marketValueBase` from the live valuation (base currency), cash rows
  from the same valuation when included. Rows with a missing price/FX are left out and counted
  in a footnote.
- Classification per symbol, cached: sector/industry from the screener snapshot
  (`useSnapshots`), falling back to `/fundamentals/{symbol}` for symbols outside the universe;
  asset class from `/symbols/{symbol}` `type` (cash → "Cash"); country is the _listing_ country
  derived from the exchange / Yahoo symbol suffix (no domicile data exists), labelled as such;
  currency from the row. Unknown → "Unclassified".
- Pure helper `portfolio/allocation.ts`: group rows into slices (key, label, value, weight,
  symbols), sorted by weight, donut collapses beyond the top 8 into "Other"; concentration check
  returns warnings for any holding above the holding threshold and any sector above the sector
  threshold (defaults 20 % / 40 %, client prefs in the portfolio store, editable in the tab).
- View: small SVG donut + legend list with a weight bar per slice; warnings as a banner above.
  Privacy mode hides amounts, keeps weights.
- Built: shorts and overdrawn cash are left out with a note; country names via
  `Intl.DisplayNames`; fundamentals fetched only after the snapshot misses a symbol, `/symbols`
  only for country / asset class. Unit tests in `allocation.test.ts`, `assetClass.test.ts`; e2e
  in `e2e/portfolio.spec.ts`.

### D1b Risk metrics and correlation — `done` 2026-12-15

Volatility, beta vs the portfolio benchmark, max drawdown, Sharpe and Sortino from the TWR
series; correlation matrix of current holdings (daily returns, selectable lookback).

Design note (2026-12-15):

- Pure math in `packages/portfolio/src/risk.ts` (exported, unit-tested): daily returns from the
  cumulative TWR points (growth-factor ratios, not pct differences); annualised volatility
  (sample stdev × √periodsPerYear, where periodsPerYear = observed points / span in years, so
  calendar-day and trading-day series both scale right); beta = cov(p, b) / var(b) on paired
  days; Sharpe = (mean − rf/periods) / sd × √periods; Sortino with downside deviation vs the same
  per-period rf; Pearson correlation matrix on pairwise-aligned daily returns. Fewer than 20
  paired returns → null ("—").
- Performance tab: new "Risk" stats group under the existing stats, computed on the selected
  range (`sliceRange`), next to the existing max drawdown. Beta only with a benchmark series.
- Risk-free rate: client pref in the portfolio store (default 0 %, annual, editable inline);
  hint that Sharpe/Sortino use it.
- Correlation: collapsible section at the bottom of the Performance tab, closed by default, loads
  only when opened. Lookback 3M / 6M / 1Y pref. Current open holdings, top 10 by weight (note if
  more), closes via `fetchDailyCloses` with the existing pool of 4. Heat-coloured grid with
  `divergingColor` (−1…1), values in cells/tooltip, symbols on both axes; average pairwise
  correlation shown as one number.
- Shared stats helpers stay in `packages/portfolio`; backtest stats untouched.
- Built: correlation pairs intersect both series' session days (`barDay`) before taking returns,
  so weekend/holiday gaps span the same interval; fetch key is the sorted symbol set with a 5 min
  result cache; blue (+) / grey (0) / amber (−) scale, diagonal muted. Follow-up: column headers
  in the 10×10 grid clip to two letters at panel width.

### D1c Dividend income — `done` 2026-12-15

Received dividends by month/year, and a 12-month forward income forecast from current shares and
the ex-dividend calendar data (B1). Yield on cost per holding.

Design note (2026-12-15):

- Panel home: the five portfolio tabs already fill ~330 px, and D1c–D1e each need room. The
  `allocation` tab becomes **Analysis** with a section picker (Allocation · Income, later
  Rebalance · Gains); the persisted tab id `allocation` maps to `analysis` on restore.
- Received: `ledger.flows` dividend entries (net, withholding, pay currency, time) converted to
  base with the historical FX at the flow time (same as valuation totals). Bar chart by month
  (last 24 months) or by year toggle; stats trailing 12M, YTD, all time, withholding total.
  Pure helpers in `packages/portfolio/src/income.ts`.
- Forecast (next 12 months, gross and est. net): per held symbol `/api/events/{symbol}`
  dividends. Model "last year repeats": every ex-date in the trailing 365 days is projected +1
  year, amount × current quantity, own currency → base at live FX. Sub-unit listings (GBp etc.)
  use the existing `subunit.ts` handling. Net estimate applies the symbol's past withholding
  ratio from the ledger (none → 0). Symbols with no history or failed fetch are listed as "no
  data"; special dividends cannot be told apart (stated in the hint). Fetch only while the
  Income section is shown, batched like `useClassification`.
- Per holding table: trailing 12M received, forward 12M, yield on cost (forward / cost basis),
  current yield (forward / market value). Privacy hides amounts, keeps yields.
- Small SVG bar component (received solid, forecast hatched/faded), no new deps.
- Built: every figure is gross (withholding and a net estimate shown apart); pence-quoted
  holdings wait for their quote currency before entering the forecast; dividends converted at
  today's rate are counted in a note; failed history fetches retry 3× after 60 s. Month view is
  12 received + 12 forecast months. Unverified against real LSE / Twelve Data events.

### D1d Rebalancing — `done` 2026-12-15

Target weights per portfolio (holding or sector level) → drift view and the buy/sell list that
restores the targets, optionally "new cash only" (no sells).

Design note (2026-12-15):

- Storage: nullable JSON column `targets` on `portfolios` (new Alembic revision after
  `c9f2a7e4d815`): `{level: "holding" | "sector", weights: {key: pct}, bandPct}`. Cash target is
  implicit, 100 − Σweights (must be ≥ 0). Validated server-side (≤ 200 keys, each 0–100, sum
  ≤ 100, band 0–50). `PortfolioUpdate` applies it only when present (explicit null clears);
  bundle export/import and the MCP serializer carry it; older bundles without it still import.
  Revision-aware save like the other portfolio fields.
- Math, pure in `packages/portfolio/src/rebalance.ts`: current base values per key (holding or
  sector via the D1a classification), cash, optional new deposit. _Full_: total = positions + cash
  - deposit, delta = total × w − current; holdings without a target go to 0. _New cash only_: no
    sells; investable = cash + deposit − cash target, spread over underweight keys in proportion to
    their shortfall, never past the target. Lines inside the drift band are listed but not traded.
    Sector level splits a sector's delta over its current holdings by weight; a sector with no
    holding is reported as "nothing to buy".
- Shares: delta → own currency at live FX → quantity at the last price; whole shares by default,
  fractional toggle, crypto always fractional; the rounding leftover stays in cash and is shown.
- UI: Analysis → **Rebalance** section. Level picker, targets editor (rows with % inputs, add
  symbol or sector, "use current weights" seed, running sum + implied cash), mode toggle, deposit
  and band inputs, result table (current %, target %, drift, trade amount, shares) with a
  "Draft" button per line that opens the transaction composer prefilled (buy/sell, symbol,
  quantity, price). Nothing is executed automatically.
- Built: migration `d4e9b1a7c630`; keys stripped, control chars rejected, holding keys
  upper-cased; no table until a target exists, untargeted holdings that full mode would sell are
  named in a warning; editor drafts kept in memory per portfolio (Discard, 409 keeps the draft).
  Postgres migration not run locally.

### D1e Realized gains report — `done` 2026-12-15

Realized P&L per tax year using the ledger's lots (FIFO / average cost), short vs long term,
CSV export. Informational only, not tax advice.

Design note (2026-12-15):

- Source: `ledger.realizations` (both cost methods; slices keep each buy's time). `closedLots`
  are always FIFO, so they are not used. One report line per realization slice: symbol, acquired,
  sold, quantity, proceeds (the sale's net proceeds split pro rata by quantity), cost (slice
  cost incl. buy fees), gain, holding days, term. Shorts and currency-mismatched trades never
  reach the ledger's realizations; the report counts ledger issues and says so.
- Term: long when sold more than one calendar year after acquisition (US style); a setting
  "Holding period split: 1 year / none". Wash sales and country rules are out of scope.
- Tax year: calendar year by default, with a start month/day pref (e.g. UK 6 April), local time
  like the income buckets.
- Currency: own-currency columns plus base: proceeds at the historical FX of the sale date, cost
  at the FX of each buy date (`rateResolver` from `income.ts`). A line with no historical rate
  uses today's rate and is flagged; a line with no rate at all is left out of base totals and
  counted.
- Pure helper `packages/portfolio/src/gains.ts`. UI: Analysis → **Gains** section: tax-year
  picker (years with sales), totals (proceeds, cost, gain, short / long), by-symbol summary,
  collapsible lot list, CSV export of the selected year (all columns, own + base, ISO dates) via
  the existing desktop `saveFile` / web download helper. Footer: informational only, not tax
  advice.
- Built: a seeded property test ties Σ line gains to the ledger's realized total per currency
  (both cost methods); lines converted without historical FX are flagged `live` and export waits
  while FX history loads; CSV numbers are plain decimals, quantity column
  `quantity_split_adjusted`.

---

## D2 Market breadth and rotation

### D2a Breadth series — `done` 2026-12-16

Computed from the nightly screener snapshot and stored daily: % above 20/50/200-day MA, new
52-week highs vs lows, advancers/decliners, A/D line, McClellan oscillator, per universe. Chartable
as `BREADTH:` symbols (like `LOCAL:`), so indicators, alerts and compare work on them.

Design note (2026-12-16):

- Source: `screener_snapshots` is one row per symbol, overwritten nightly, so it has no history.
  The screener job already loads ~450 daily bars per symbol; it hands each symbol's
  (session date, close, high, low) series to a breadth collector during the run. After a `done`
  or `partial` run (next to the `evaluate_screens` hook) breadth is computed for every session the
  bars cover and upserted. First run backfills ~1 year; later runs refresh the window and old rows
  beyond it stay. Survivorship: history uses today's membership (documented).
- Pure math in `services/breadth/compute.py` (unit-tested), no I/O. Per universe and session day,
  over members with a bar that day and the previous one: `members`, `adv`, `dec`, `unch`;
  `above20/50/200` with their own denominators `n20/n50/n200` (only symbols with enough history
  for that SMA); `highs`/`lows` = close-based new 252-session high/low (needs 252 prior bars,
  denominator `n52`). Days where under half of the universe's members have a bar are skipped.
- Storage: table `breadth_daily` (universe, day) PK with the raw counts above plus
  `computed_at`. Alembic migration after `d4e9b1a7c630`. Derived values are computed at read time
  from the stored counts, so cumulative series stay consistent when the window shifts.
- Universes: each screener list (`sp500` → `SP500`, `ndx100` → `NDX100`) plus `STOCKS` (all tracked
  stock-class symbols). Crypto/ETF/commodity excluded.
- Symbols: `BREADTH:<UNIVERSE>.<METRIC>`. Metrics: `ABOVE20`, `ABOVE50`, `ABOVE200` (% of
  denominator), `HIGHS`, `LOWS`, `NHNL` (highs − lows), `ADV`, `DEC`, `NETADV` (adv − dec),
  `ADLINE` (cumulative net advances over stored history), `MCO` (McClellan oscillator: EMA19 −
  EMA39 of ratio-adjusted net advances, 1000 × (adv − dec) / (adv + dec), so universes of any size
  compare). Bars: O = H = L = C = value, volume 0, daily sessions; weekly/monthly the same way
  `LOCAL:` resamples; intraday intervals rejected like other daily-only data.
- Backend plumbing mirrors `LOCAL:`: `breadthns.py` (prefix, parse, validate), branches in
  `services/bars.py`, `services/symbols.py` (info + search lists all breadth symbols with
  readable names, e.g. "S&P 500 · % above 50-day MA"), `services/market.py` (quote = last value
  and change vs previous), route guards. Read API `GET /breadth/universes` (universes, metrics,
  latest day) for D2b. Screener does not scan breadth symbols.
- Frontend: watchlist symbol regex and `mapSymbol` accept `BREADTH:`, no live quote
  subscription, options/fundamentals features disabled, expression lexer namespace works.
  Charting, compare, indicators and alerts go through the normal bars API.
- Docs: `docs/breadth.md` (metrics, universes, survivorship note, data from the tracked sample).
- Built: breadth reads each member's cached daily `Bar` rows after the run (one symbol at a time,
  per-symbol flags computed once and summed per universe); the upsert never lowers a day's
  coverage (`excluded.members >= stored.members`); universe denominators are tracked stock-class
  members only; `tracked_symbols_readonly` avoids side effects. Highs/lows close-based and strict;
  EMAs SMA-seeded so `MCO` starts on the 39th stored day. Provider switch clears `breadth_daily`,
  the manual cache clear doesn't. Migration e7a31c5b9d42 not run on Postgres locally.

### D2b Market overview — `done` 2026-12-16

Dashboard: breadth gauges, sector performance strip (1D/1W/1M/YTD), top movers and gaps,
index snapshot. Reuses the heatmap and hotlists.

Design note (2026-12-16):

- Full-window screen like Screener/Watchlists: `ScreenId` `'overview'`, lazy page in `App.tsx`,
  `registerOverviewCommands()` with `view.overview` (Alt+Shift+O) / `view.overview.close`,
  NavRail button, `scr-root`-style region with a back button. i18n keys in `i18n/en.ts`.
  Code in `apps/web/src/overview/`, plain CSS `overview.css` with `ov-*` classes, Instrument Glass
  rules (opaque docked panels, jade/coral only for direction, iris only for focus/selection,
  numbers in `--font-num`, sentence-case faint section labels, `.wl-seg` segmented pills).
- One universe picker in the header (S&P 500 · Nasdaq 100 · All stocks) drives breadth, movers
  and heatmap; `list:sp500` / `list:ndx100` / `stocks` for hotlists, `SP500` / `NDX100` / `STOCKS`
  for breadth. Universe and sector period are persisted prefs (`overview/prefs.ts`).
- Layout, top to bottom (responsive grid, collapses to one column when narrow):
  1. Index snapshot: tiles for `^GSPC`, `^IXIC`, `^DJI`, `^VIX` (+ `^RUT` if the alias map
     supports it): last, change %, `Sparkline`; live via `useLiveQuotes`. Missing quote → "—".
  2. Breadth: from `GET /breadth/universes` (`cachedJson`) plus last ~60 daily bars per shown
     series (`/bars`, cached). Meters 0–100 % for `ABOVE20/50/200` (neutral fill, 50 % tick,
     direction tint only on the day change), advancers vs decliners split bar, new highs vs
     lows, McClellan value with sign colour and sparkline. Each tile has the as-of day; click
     opens the `BREADTH:` symbol on the chart (close screen + set symbol, the way other pages
     open a symbol). Empty state before the first screener run explains when data appears.
  3. Sectors: 11 SPDR sector ETFs (XLK XLF XLE XLV XLI XLY XLP XLU XLB XLRE XLC) via the
     batched `/screener/snapshot` loader; period toggle 1D / 1W / 1M / YTD (`chg1d`, `perf1w`,
     `perf1m`, `perfYtd`; 1D overlays live quotes); horizontal diverging bars sorted by value,
     sector names next to tickers, click opens the chart.
  4. Movers: four compact lists via `useHotlist` + `HotlistRows`: gainers, losers, gap up, gap
     down (10 rows each), live overlay as in the Hotlists panel; "more" opens the Hotlists
     navigator section with that kind.
  5. Heatmap: `HeatmapPanel` for the picked universe (All stocks → top 500 by market cap),
     grouped by sector, colour metric follows the sector period; data from the batched snapshot
     loader; rendered only when scrolled into view.
- Pure logic (`overview/model.ts`: universe mapping, sector rows + sort, meter values, breadth
  tile model from the universes payload) unit-tested; static-render component tests; e2e spec
  `e2e/overview.spec.ts` with mocks added to `e2e/market.ts` (breadth universes, bars, snapshot,
  hotlists) so the sandbox guard passes. No backend changes expected.
- Docs: `docs/overview.md`.
- Built: heatmap uses one `/screener/scan` (universe filter, top 500 by mcap) since no endpoint
  lists members; its colour metric is local to the page (new `colorBy`/`onColorBy` props on
  `HeatmapPanel`), size stays the shared pref; heatmap live quotes capped to what's left of
  `MAX_WS_SYMBOLS` after indexes, sectors and movers (144); `^RUT` included; breadth tiles open
  `NETADV` / `NHNL` for the split tiles; snapshot loader tells failed from untracked
  (`failedSnapshots`/`retrySnapshots`). Follow-ups: movers "no snapshot" empty state still tall;
  sector bars use a symmetric scale (asymmetric would use space better).

### D2c Relative Rotation Graph — `todo`

RRG (JdK RS-Ratio vs RS-Momentum, tail length setting) for sector ETFs or any watchlist against a
chosen benchmark.

---

## D3 Daily digest — `todo`

Scheduled pre-open and/or post-close message through the existing notify channels: watchlist
movers, earnings today, alerts fired, portfolio day P&L, new 52-week highs in watched lists,
breadth summary (after D2a). Optional AI-written summary on top (D6 machinery).

---

## D4 SEC EDGAR data (free, no key)

SEC asks automated clients for a descriptive User-Agent with contact info: make it an admin
setting, never hard-code personal data. Respect the 10 requests/second fair-access limit, cache
hard. US symbols only (ticker → CIK map).

### D4a Insider trades — `todo`

Form 4 transactions in symbol info + optional chart markers (buys/sells).

### D4b Filings feed — `todo`

10-K / 10-Q / 8-K list with links in symbol info; optional "new filing" alert.

### D4c Institutional holders — `todo`

13F top holders and quarter-over-quarter changes.

### D4d Screener fields — `todo`

Insider net buying (shares / value, 90 days), count of insider buyers.

---

## D5 Trading workflow

### D5a Position-size calculator — `todo`

Account size + risk % (or fixed amount) → shares, from the Long/Short position drawing or a
small dialog; account size can come from a portfolio.

### D5b Plan → journal → transaction — `todo`

"Plan trade" from the position drawing creates a journal entry pre-filled with entry, stop,
target and screenshot; marking it filled creates the portfolio transaction.

### D5c Read-only broker sync — `todo`

Pull transactions from Alpaca and IBKR Flex queries instead of CSV export/import. No order
placement.

---

## D6 AI extensions

### D6a Saved conversations — `todo`

Keep Ask AI threads per symbol (open follow-up from local-ai.md §6).

### D6b Journal coach — `todo`

AI reads journal + portfolio stats (win rate by setup, tag, weekday, hold time, R multiples) and
points out patterns. Stats computed in code, the model only explains them.

### D6c Earnings recap and watchlist review — `todo`

One-click AI summary after an earnings report (fundamentals + price reaction) and a review pass
over a watchlist.

---

## D7 Leftovers and reach

### D7a Options strategy builder — `todo` (v3 B4 leftover)

Multi-leg builder on the options chain with payoff diagram, breakevens and max profit/loss.

### D7b Economic calendar — `todo` (v3 B1 leftover)

Needs a provider first; skip again if none is usable without a key.

### D7c Scripts in the screener — `todo` (v3 B2b leftover)

### D7d Phone layout — `todo`

Touch-friendly single-column layout for the PWA and small windows: chart, watchlist, alerts,
portfolio.
