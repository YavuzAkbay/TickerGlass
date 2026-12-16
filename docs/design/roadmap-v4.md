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

### D2c Relative Rotation Graph — `done` 2026-12-16

RRG (JdK RS-Ratio vs RS-Momentum, tail length setting) for sector ETFs or any watchlist against a
chosen benchmark.

Design note (2026-12-16):

- Where: new "Rotation" card on the market overview screen, after Sectors, rendered only when
  scrolled into view (like the heatmap). Code in `apps/web/src/rrg/` (math, data hook, chart),
  section wrapper in `overview/RotationSection.tsx`.
- Controls: source (Sectors = the 11 SPDR ETFs from `overview/model.ts`, or any of the user's
  watchlists via `useWatchlistStore` + `sortedLists`; first 20 plain symbols, expressions and
  `BREADTH:`/`LOCAL:` skipped, note when capped); benchmark (SPY default; SPY · QQQ · ^GSPC ·
  custom symbol input); timeframe weekly (default) / daily; tail length 1–20 (default 8).
  Persisted in overview prefs (bump to v2, v1 migrates); hidden symbols persisted per source.
- Data: `fetchDailyCloses` (cached per UTC day) for members + benchmark, 600 bars, through
  `runPool` with abort on unmount/control change. Weekly = last close of each ISO week built
  client-side from the daily closes (one cache, no provider weekly differences). Member closes
  aligned to the benchmark's dates (as-of, no forward fill beyond one bar).
- Math (`rrg/math.ts`, pure, unit-tested). JdK's formula is proprietary; documented open
  approximation: `rs = 100 × close / bench`; `RS-Ratio = 100 + z(rs, n)`, where z is the
  rolling z-score of rs over n periods; `RS-Momentum = 100 + z(ΔRS-Ratio, n)` (one-period change
  of RS-Ratio, z-scored over n). Both centre on 100, comparable across symbols. n = 10 weekly,
  14 daily. Symbols without enough history (2n + tail) listed as "not enough history".
- Chart: SVG with fixed viewBox, width 100 %, square-ish plot. Axes auto-scale symmetric around
  100 to fit every visible point plus padding. Centre crosshair at 100/100, quadrant labels
  Leading (top-right) · Weakening (bottom-right) · Lagging (bottom-left) · Improving (top-left)
  with faint neutral quadrant tints (no jade/coral: this is relative strength, not price
  direction; iris only for the hovered/focused symbol). Each symbol: categorical colour, tail
  polyline with small dots, bigger head dot with ticker label; `<title>` tooltip with RS-Ratio,
  RS-Momentum, quadrant and date. Click head or legend row → open symbol on the chart.
- Legend table beside the chart (below when narrow): colour, symbol, name, quadrant, RS-Ratio,
  RS-Momentum, show/hide toggle; keyboard reachable, rows are buttons.
- Tests: math (z-score windows, weekly resample, alignment, quadrant classification, history
  gate), prefs v1→v2, static render of the chart; e2e with a new `mockBars` route in
  `e2e/market.ts` (deterministic series per symbol) covering source switch, tail change,
  hide/show, open in chart. Docs: section in `docs/overview.md`.
- Built: closes aligned by session day (`dayOf`, 6 h shift like portfolio `barDay`), a missing
  member day filled once only from a close ≤ 4 days old; the in-progress week stays the head and
  is labelled "week to date"; population sd, sd = 0 → 100; nice axis ticks always including 100;
  colours indexed by position in the full source list, dashed tails from the third colour ring;
  prefs v2 prune hidden entries of deleted lists. Follow-ups: chart capped at 640 px high leaves a
  gap on very wide screens; no static-render test of `RotationSection` (watchlist store needs
  `location`), e2e covers it. D2 group complete.

---

## D3 Daily digest — `done` 2026-12-16

Scheduled pre-open and/or post-close message through the existing notify channels: watchlist
movers, earnings today, alerts fired, portfolio day P&L, new 52-week highs in watched lists,
breadth summary (after D2a). Optional AI-written summary on top (D6 machinery).

Design note (2026-12-16):

- Editions: **close** (built right after a `done`/`partial` screener run on a trading day, so
  snapshots and breadth are fresh) and **pre-open** (at a per-user time, default 08:30 in
  `screener_tz`, trading days only via `services/holidays.py`). Each user enables either or both;
  off by default.
- Job: `services/digest/` with `DigestJob` (peer of `ScreenerJob`, started/stopped in
  `stack.py`, holds a `job_leases` lease) — a schedule loop for pre-open plus a hook called by the
  screener job next to `_update_breadth` for close. Loops owners like `evaluate_screens`, each
  inside `scope_to_owner`; one user's failure is logged and doesn't stop the rest.
- Storage: table `digests` (id, owner_id, edition, day, created_at, subject, body text, sections
  JSON, status) with unique (owner_id, edition, day) → idempotent across restarts and reruns.
  Prefs in the per-user `settings` store under key `digest`; the alert-log cursor in the digest
  row (last `alert_log` id included). Alembic migration after `e7a31c5b9d42`.
- Content (pure builder `services/digest/build.py`, unit-tested, plain text, sections skipped
  when empty, capped to 3500 chars with "… N more" so Telegram's 4096 fits):
  - Market: S&P 500 breadth line (% above 50/200-day, adv/dec, new highs/lows, McClellan) from
    `breadth_daily`, plus SPY / QQQ / IWM change from snapshots when tracked.
  - Watchlist movers: top 5 up / down by `chg1d_pct` over the user's watchlist symbols (all lists
    or chosen ones); pre-open adds the largest gaps from the last snapshot only when fresh.
  - New 52-week highs / lows among watched + held symbols.
  - Earnings: watched + held symbols reporting today (pre-open) or next trading day (close), via
    `calendar_items`; estimated dates marked.
  - Alerts fired since the previous digest: count + up to 10 lines from `alert_log`.
  - Holdings: day move of held symbols (net quantity > 0 from buy/sell transactions; position
    sizes not used) with per-symbol % only. Portfolio P&L in money needs server-side position and
    FX math → follow-up, noted in docs.
  - Optional AI summary (2–4 sentences) on top, via the server AI backend (`ai/config.py`
    `resolve`), 60 s timeout, cloud rate limit respected; failure → digest without it.
- Delivery: same channel model as alerts — user picks among configured instance channels
  (`channel_configured`) plus an optional personal webhook URL; queued through the existing
  outbox/`alert_deliveries` retry path as a `digest` kind (no alert_log row). Email subject
  "TickerGlass pre-open digest · <day>". Settings hint: instance channels are shared, so the
  holdings section is off by default.
- API: `GET/PUT /digest/prefs`, `GET /digest/history?limit=` (own digests), `POST
  /digest/preview?edition=` (build now, don't send or store), `POST /digest/send-now?edition=`
  (build + send, stored, rate-limited to 1 per minute per user).
- Web: Settings dialog "Digest" tab next to Alerts: edition toggles, pre-open time, channels
  (configured only), watchlist scope, section toggles, AI summary toggle, Preview (shows the text)
  and Send now; recent digests list with expandable bodies.
- Tests: builder (each section, truncation, empty), schedule (trading days, pre-open time,
  holidays, DST), job idempotency + per-owner isolation (`api/tests/multiuser.py`), delivery
  queue, routes; web tab static render + e2e with mocks. Docs: `docs/digest.md`.
- Built: `alert_deliveries.log_id` nullable + `digest_id` FK (migration f2b84d6e1a73, also adds
  `digests`); dispatcher `_process_digests` on the alert retry path; screener `after_snapshot`
  hook runs detached so the run slot clears; lease renewed per user; empty scheduled digests
  stored as `empty`, not sent; a `partial`-run close digest is replaced by a later complete run
  while unsent; held symbols feed highs/earnings only with the holdings section on; alert cursor
  advances only for delivered digests with the alerts section on, send-now excludes the replaced
  row; preview skips AI and is limited to 6/min; pre-open time < 12:00; prefs read lenient per
  field. Follow-ups: portfolio P&L in money (server-side position + FX math), split-aware
  holdings, per-user digest time zone, earnings estimate flag.

---

## D4 SEC EDGAR data (free, no key)

SEC asks automated clients for a descriptive User-Agent with contact info: make it an admin
setting, never hard-code personal data. Respect the 10 requests/second fair-access limit, cache
hard. US symbols only (ticker → CIK map).

### D4a Insider trades — `done` 2026-12-16

Form 4 transactions in symbol info + optional chart markers (buys/sells).

Design note (2026-12-16):

- Not a `MarketDataProvider` method (would touch every provider + guard). New package
  `services/sec/`: `client.py` (EDGAR HTTP), `form4.py` (pure XML parser), `insiders.py`
  (service + storage), shared by D4b–D4d later.
- Config: admin setting `sec_config` in `app_meta` → `{user_agent}` (e.g. "Acme Research
  ops@acme.example"); env `SEC_USER_AGENT` wins. Validated: printable ASCII, 8–200 chars, must
  contain an `@` (SEC wants a contact). Nothing hard-coded; unset → feature reports
  `not_configured` and makes no SEC calls. `GET/PUT /api/sec/config` (admin). Web: Server tab
  "SEC EDGAR" block with the field + hint text.
- HTTP: `JsonHttp`-style stdlib client with injectable `send`, hosts `www.sec.gov` +
  `data.sec.gov` only, no redirects, `Accept-Encoding: gzip` handled, body cap 5 MB. Process-wide
  limiter: 8 req/s (under SEC's 10), 429/403 → back off (respect Retry-After, else 60 s) and
  report `UpstreamUnavailable`. Metrics `upstream.record("sec", …)`.
- Ticker → CIK: `https://www.sec.gov/files/company_tickers.json` into table `sec_tickers`
  (ticker PK upper-case, cik int, name, updated_at), refreshed when older than 24 h, on demand.
  US only: `exchanges.split_symbol(symbol)` exchange `None` (no suffix) and not crypto/FX/index
  (`^`, `=`, `-USD`, `BREADTH:`); `BRK.B` / `BRK-B` both map to SEC's `BRK-B`.
- Filings: `https://data.sec.gov/submissions/CIK##########.json` `filings.recent` → forms `4` /
  `4/A` filed within the window (default 365 d, max 730 d, at most 80 filings per symbol per
  refresh). Raw XML at `Archives/edgar/data/<cik>/<accession-no-dashes>/<primaryDocument with
  the leading `xsl…/` dir stripped>`.
- Parser (`form4.py`, stdlib ElementTree; reject input with `<!DOCTYPE`/`<!ENTITY` before
  parsing): issuer, reporting owners (name, isDirector / isOfficer + officerTitle /
  isTenPercentOwner / isOther → role string), every `nonDerivativeTransaction` and
  `derivativeTransaction`: date, code (P, S, A, M, F, G, D, …), A/D, shares, price,
  sharesOwnedFollowing, derivative flag. Footnote-only values → `null`. Multiple owners on one
  filing → joined names.
- Storage: `insider_trades` (accession, seq PK; cik index; filed date, trade date, owner,
  role, code, acquired bool, shares float, price float null, owned_after float null, derivative
  bool) + `sec_fetch_state` (cik PK, checked_at, last_accession). Instance-wide (no owner_id),
  like `breadth_daily`. Refresh on read when `checked_at` > 6 h old; only accessions not yet
  stored are downloaded; per-CIK `asyncio.Lock`/thread lock so concurrent reads share one
  refresh. Upstream failure with stored rows → serve them with `stale: true`. Migration after
  `f2b84d6e1a73`.
- API `GET /api/insiders/{symbol}?days=365` (auth like other market routes):
  `{symbol, status: ok|unsupported|not_configured|unknown, cik, name, stale, updated_at,
  trades: [{accession, filed, date, t, owner, role, code, acquired, shares, price, value,
  owned_after, derivative, url}], summary: {days: 90, buys, sells, buy_shares, sell_shares,
  buy_value, sell_value, net_value, buyers}}` — `t` = trade date 00:00 UTC unix s, `url` =
  filing index page; summary counts open-market only (codes P / S, non-derivative). Newest
  first.
- MCP tool `get_insider_trades(symbol, days)` mirroring the route.
- Web: symbol info section `insiders` ("Insider trades", default collapsed) after Key stats:
  90-day summary line (net value, buyers / sellers), table date · insider · role · type ·
  shares · price · value · owned after, filter chip "Open-market only" (default on) vs all
  codes, filing link, states for unsupported / not configured (admin hint) / empty / stale.
  Chart: `EventPrefs.insiders` (default off, Events settings tab) → markers group `insiders`,
  one per day aggregated: green `B` below bar for net buys, red `S` above for sells, tooltip
  text with count + value; replay clock respected like `buildEventMarkers`.
- Tests: parser fixtures (buy, sale, multi-owner, derivative-only, footnote price, 4/A, DOCTYPE
  reject), client (UA header, limiter, 429 backoff, host allowlist) with fake `send`, service
  (CIK map, incremental refresh, stale fallback, window), routes (unsupported, not configured,
  admin-only config); web marker builder + section render + e2e with mocks. Docs:
  `docs/sec.md`.
- Built: migration a91c3e5d7b20 (`sec_tickers`, `insider_trades`, `sec_fetch_state`,
  `sec_skipped_filings`); `/api/sec/config` uses `{userAgent, source, configured, locked}` (409
  when env-locked); `summary.sellers` added; only a 4/A supersedes earlier rows of the same
  owner + period; filing cap counts unknown filings only and backfills on later reads;
  `covered_since` refetches wider windows; on-conflict-do-nothing inserts; non-UTF-8 XML
  refused; 5 min back-off after upstream failure, Retry-After clamped to 15 min; trades older
  than 760 d pruned; web table is 5 columns (role / owned-after on a sub-line), replay gates
  markers on the filing date, config save invalidates the insiders cache + markers. Follow-ups:
  Postgres conflict path untested, only `filings.recent` read.

### D4b Filings feed — `done` 2026-12-17

10-K / 10-Q / 8-K list with links in symbol info; optional "new filing" alert.

Design note (2026-12-16):

- One submissions fetch serves both features: extract `services/sec/submissions.py`
  (`fetch_submissions(cik, client)` → company name + all `filings.recent` rows: form,
  accessionNumber, filingDate, acceptanceDateTime, reportDate, primaryDocument,
  primaryDocDescription, items). `InsiderService` uses it too; every fetch upserts the non-insider
  rows into `sec_filings`, so an insider refresh also refreshes filings and vice versa.
- Table `sec_filings` (accession PK, cik, form, filed date, accepted_at tz datetime null,
  report_date null, primary_doc, description null, items str null; index (cik, filed)). Forms 3 /
  4 / 5 (+ /A) excluded (D4a has them). Kept 2 years, pruned per CIK on refresh.
  `sec_fetch_state.filings_checked_at` (new column). New migration after `a91c3e5d7b20`.
- Group per form (server-side, in payload): `periodic` (10-K, 10-Q, 20-F, 40-F, 10-KT, + /A),
  `current` (8-K, 6-K, + /A), `ownership` (SC 13D/G, SCHEDULE 13D/G, + /A), `proxy` (DEF 14A,
  DEFA14A, PRE 14A), `offering` (S-1, S-3, F-1, F-3, 424B*), `other`.
- Service `FilingsService` (`services/sec/filings.py`, `app.state.filings`): same not_configured
  / unsupported / unknown / stale handling, same per-CIK lock (shared helper with insiders),
  freshness 1 h on read, 5 min back-off after failure, on-conflict-do-nothing inserts.
- API `GET /api/filings/{symbol}?limit=100` (max 300, sign-in): `{symbol, status, cik, name,
  stale, updated_at, filings: [{accession, form, group, filed, accepted, report_date,
  description, items: ["2.02", …], url (filing index), doc_url (primary document)}]}` newest
  first. 8-K item labels live in the web (pure map). MCP tool `get_sec_filings(symbol, group?,
  limit)`.
- New-filing alert: own owner-scoped table `filing_alerts` (id, owner_id, symbol, cik, groups
  JSON list, notify JSON, active bool, cursor tz datetime, created_at, updated_at; unique
  (owner_id, symbol)) — not the price-alert `alerts` table (that one is evaluated by the Node
  service). `notify` = same shape + validation as price alerts. Create validates US symbol →
  CIK (422 otherwise); cursor starts at now (no backfill); max 50 per user.
  - API: `GET /api/filing-alerts`, `PUT /api/filing-alerts/{symbol}` (create/update: groups,
    notify, active), `DELETE /api/filing-alerts/{symbol}`. Owner-scoped (`OwnedSessionDep`).
  - Job `FilingAlertJob` (`services/sec/alert_job.py`, peer of `DigestJob`, started/stopped in
    `stack.py`, `Lease(engine, "sec-filings")`): every 10 min, only when SEC configured; distinct
    CIKs across active alerts (system scope) → refresh submissions when older than 10 min; then
    per owner (`scope_to_owner`) each alert fires for filings in its groups with `accepted_at` >
    cursor (fallback filed date), oldest first, max 10 per alert per tick, via
    `record_log_entry(kind="filing", fire_id="filing:<alert_id>:<accession>", message "AAPL
    filed 8-K · Results of operations", values {form, group, accession, url, items})`; cursor
    advances to the newest fired. One owner's failure is logged and doesn't stop the rest.
- Web: symbol info section `filings` ("SEC filings", default collapsed) after Insider trades:
  group chips (All · Periodic · Current · Ownership · Proxy · Offering; default All), rows date ·
  form · description / 8-K item labels · link to document (+ index link), first 10 then "Show
  all"; same states as insiders. Header action: bell button → popover with group checkboxes +
  channel picker (reuse the alert dialog's notify picker) → `PUT`; filled bell when active,
  remove option. Alert log renders `kind: "filing"` entries with the form + link. Alerts panel
  lists filing alerts (symbol, groups, active toggle, delete). Config save also invalidates the
  filings cache.
- Tests: submissions parser (all forms, missing optional arrays), group map, service (freshness,
  shared fetch with insiders, prune, stale), routes, alert CRUD + owner isolation
  (`api/tests/multiuser.py`), job (fires once per accession, cursor, groups filter, no backfill,
  lease, per-owner failure isolation, not configured → idle); web 8-K item map, section render,
  bell popover, log row, e2e with mocks. Docs: extend `docs/sec.md`.
- Built: migration c47d9a1e5b38 (`sec_filings`, `filing_alerts` with `since` + `cursor`,
  `sec_fetch_state.filings_checked_at`); shared `services/sec/base.py` + `submissions.py`, one
  `CikLocks` passed to both services; insider refresh also refreshes the feed (not the reverse);
  hashed `fire_id` (`alert_log.fire_id` is 36 chars); job wired in `app.py` next to `DigestJob`;
  alerts fire for filings after `since` within a 1-day look-back behind `cursor`, deduped by
  `fire_id`; time-less filings stamped end of day; adding groups / reactivating / importing
  restarts `since`; `PATCH /api/filing-alerts/{symbol}` (404 when gone) used by the web for
  edits; `filingAlerts` in the user data bundle; ≤ 500 CIKs refreshed per pass; log message uses
  8-K item numbers; alert log API has no `kind`, web detects filings by `values`. Follow-ups:
  CIK remaps not followed, 50-cap can overshoot under races, shared `last_attempt` back-off.

### D4c Institutional holders — `done` 2026-12-17

13F top holders and quarter-over-quarter changes.

Design note (2026-12-17):

- Source: SEC "Form 13F data sets" (`sec.gov/data-research/sec-markets-data/form-13f-data-sets`),
  one ZIP per 3-month filing window (`01sep2026-30nov2026_form13f.zip`, ~100 MB, tab-separated
  UTF-8 files with headers: SUBMISSION, COVERPAGE, INFOTABLE, …). 13F is filed by managers, so a
  per-issuer view needs the bulk set; no per-symbol API exists. No third-party mapping
  (OpenFIGI etc.): SEC only, as for all of D4.
- Opt-in: `sec_config.holders` (bool, default off; admin toggle in the SEC EDGAR block with
  "downloads ~200 MB per quarter, uses ~N MB of disk"). Off → status `disabled`, no downloads.
- Job `HoldersJob` (`services/sec/holders_job.py`, wired in `app.py` like `FilingAlertJob`, lease
  `sec-13f`): daily check when enabled + configured; finds the newest window ZIP by parsing the
  data-sets page links (`*_form13f.zip`), ingests when its name differs from the last ingested
  one. Admin `POST /api/sec/holders/ingest` (run now) and status in `GET /api/sec/config`
  (`holders: {enabled, period, prev_period, window, ingested_at, filers, securities, running,
  error}`).
- Download: new streaming `SecClient.download(url, dest, max_bytes=400 MB)` (same UA, limiter,
  allowlist, no redirects; chunked to a temp file, never in memory). stdlib `zipfile`; reject
  members with path separators / absurd uncompressed size (zip-bomb cap 2 GB per member,
  streamed).
- Ingest (`services/sec/f13.py`, pure-ish, unit-tested on small synthetic ZIPs): parse by
  header name (tolerant; fail clearly on missing required columns). Report period = most common
  `PERIODOFREPORT` among 13F-HR in the newest window; previous period from the previous window
  (download both; 2 ZIPs). Per filer (CIK) per period: latest 13F-HR or 13F-HR/A RESTATEMENT is
  the base, later NEW HOLDINGS amendments add rows; 13F-NT ignored. Rows with `PUTCALL` set or
  `SSHPRNAMTTYPE` ≠ SH dropped. VALUE normalised to dollars (×1000 for filings before
  2023-01-03). Sum per (filer, CUSIP). Staging in a temp SQLite file, then write compact results;
  temp files always removed.
- Storage (instance-wide, replaced atomically per ingest — write new rows under the new period,
  then delete older periods): `f13_filers` (cik PK, name), `f13_securities` (period, cusip PK;
  issuer name, class title, holders, shares, value, holders_prev, shares_prev, new, closed,
  increased, decreased), `f13_holders` (period, cusip, filer_cik PK; shares, value, prev_shares,
  rank) keeping the top 50 by shares per CUSIP for the current period plus up to 20 largest
  closed positions (shares 0, prev_shares > 0), `f13_state` single row in `app_meta` (key
  `sec_13f_state`). New migration after `c47d9a1e5b38`.
- Ticker → CUSIP (`sec_cusips`: ticker PK, cusip, source `13g`|`name`|`manual`, checked_at):
  resolved lazily on first holders request. 1) newest ownership-group filings of the issuer CIK
  (from `sec_filings`, SC 13D/G and SCHEDULE 13D/G, up to 3 docs): find a 9-char CUSIP with a
  valid check digit (XML element whose name contains "cusip", else text after "CUSIP") whose
  issuer prefix appears in `f13_securities`. 2) fallback: normalised SEC company name vs
  `f13_securities` issuer names (strip INC / CORP / CO / LTD / PLC / punctuation), common-stock
  class titles (COM, COMMON, ORD, SHS, CL A…), most-held wins → `source: name` shown as
  approximate. Multi-class issuers: same 6-char prefix, several CUSIPs → prefer the 13G CUSIP;
  admin override `PUT /api/sec/cusip/{symbol}` `{cusip|null}`. Re-resolve after 30 days or a
  new ingest when unresolved.
- API `GET /api/holders/{symbol}?limit=25` (max 50, sign-in): `{symbol, status: ok | unsupported
  | not_configured | disabled | no_data | unmapped | unknown, cusip, cusip_source, issuer,
  period, prev_period, summary: {holders, holders_prev, shares, shares_prev, value, new, closed,
  increased, decreased}, holders: [{cik, name, shares, value, prev_shares, change, change_pct,
  status: new | added | reduced | unchanged}], closed: [{cik, name, prev_shares}]}`. Values in
  dollars, `period` ISO dates. MCP tool `get_institutional_holders(symbol, limit)`.
- Web: symbol info section `holders` ("Institutional holders", default collapsed) after SEC
  filings: header "13F · as of <period>" + approx badge when `cusip_source = name`; summary
  (holders and Δ, shares held and Δ %, new / closed counts, % of shares outstanding when
  KeyStats has it); table manager · shares · change (Δ shares, % with up/down tone) · value;
  chips All · Added · Reduced · New · Closed; first 10 then "Show all"; note "13F: long US
  equity positions of managers > $100M, filed up to 45 days after quarter end". States:
  disabled (admin: enable in Settings → Server → SEC EDGAR), not configured, unsupported,
  unmapped, no_data. Admin SEC block: toggle, status line, "Ingest now", CUSIP override field
  is out of scope for the UI (API only).
- Tests: f13 parser on synthetic ZIP fixtures (amendment combos, NT, put/call, PRN, value
  units, period choice, missing columns, zip safety), download streaming cap, job (new window
  only, lease, disabled/not configured idle, failure keeps old data), CUSIP check digit +
  extraction (XML + text fixtures) + name fallback + multi-class, routes/status/override
  (admin-only), payload math; web section render, chips, states, admin toggle, e2e mocked.
  Docs: `docs/sec.md` section.
- Built: migration d83f6a2c9e15 (`f13_filers`, `f13_securities`, `f13_holders` with a `gen`
  column in the PK, `sec_cusips`); streaming `SecClient.download` (Content-Length check);
  `services/sec/{f13,cusip,holders,holders_job}.py`. Ingest writes a new generation and flips
  `sec_13f_state.gen` in one transaction, so a failed or forced re-ingest keeps serving the old
  data; lease TTL 10 min with a heartbeat thread; job every 6 h, a failed window skipped for
  24 h unless forced; temp files under the DB directory with a 2 GiB free-space check;
  `cusip_source` `13g | name | manual | ambiguous` (class suffix matched against `CL x`, web badge
  for name / ambiguous); blank-type 13F-HR/A counts as a restatement only without an original;
  `running` = any worker holds the lease. Web caches `ok` 6 h, other statuses 1 min. Follow-ups:
  parser only run on synthetic ZIPs (verify on the first real ingest), Postgres path and
  heartbeat untested on Postgres, % of shares outstanding not reactive.

### D4d Screener fields — `done` 2026-12-18

Insider net buying (shares / value, 90 days), count of insider buyers.

Design note (2026-12-17):

- Fields (ids frozen once released; new screener category `insider`): `insiderNetValue90d`
  (USD, buy value − sell value), `insiderNetShares90d` (shares), `insiderBuyers90d`,
  `insiderSellers90d` (distinct insiders). Same rules as the insider panel summary: open-market
  P / S, non-derivative, after the 4/A dedupe — one shared Python function, no SQL re-implementation.
  `0` when swept with no trades; `null` when not swept, non-US or feature off.
- Storage: table `screener_insiders` (symbol PK, cik, net_value, net_shares, buyers, sellers,
  buys, sells, as_of date, computed_at), instance-wide, untouched by provider fundamentals
  wipes. `query.py` LEFT JOINs it as `ins`; FieldSpecs point at its columns, so filter, sort,
  formulas, projection, saved screens, screen alerts and MCP `screener_fields` work as for other
  columns. FieldDef `available` = feature enabled. Migration after `d83f6a2c9e15`.
- Fill: opt-in `sec_config.screenerInsiders` (default off; admin toggle in the SEC EDGAR block,
  disabled without a User-Agent; "about one SEC request per stock per day, first fill 10–20
  min"). `InsiderSweepJob` (`services/sec/insider_sweep.py`, lease `sec-insider-sweep` with
  heartbeat like `HoldersJob`, wired in `app.py`): hourly tick; sweeps stock-class screener
  symbols that map to a CIK (`sec_ticker`) whose insider state is older than 20 h, through a
  new public `InsiderService.refresh(symbol, days=90)` (same locks, freshness, back-off, caps);
  paced to ≤ 5 req/s so interactive SEC requests keep headroom; one symbol's failure is logged
  and skipped. After each pass recompute every row from stored trades (the 90-day window slides
  daily even without new filings); symbols that left the universe are deleted.
- Status in `GET /api/sec/config`: `screenerInsiders: {enabled, symbols, swept, pending,
  lastRunAt, running, error}`; `PUT` partial body accepts `screenerInsiders: bool`; `POST
  /api/sec/insiders/sweep` (admin, run now, 202 `{started}` / 409).
- Web: category `insider` in the field picker (order after fundamentals), `scr.f.*` labels,
  server-screener columns + renderers (signed money with up/down tone, counts), CSV columns;
  SEC block toggle + status line + "Sweep now". Watchlist columns out of scope.
- Tests: summary function shared with the panel (parity test), sweep (only stale, pacing,
  failure isolation, lease, disabled idle, universe removal, window slide recompute), query
  (filter / sort / null handling with the LEFT JOIN), field list pins in screener tests, routes;
  web picker category, column renderers, CSV, SEC toggle, e2e mocked. Docs: `docs/screener.md`
  field table, `docs/sec.md`.
- The first sweep fills everything at once, so screen alerts on insider fields can fire a burst
  (same as fundamentals).

- Built: migration e5a7c1b94d02 (`screener_insiders`); shared `summary_of` for panel + sweep
  (panel summary gains `net_shares`); fields appended at the end of `FIELDS` (shared formula
  vectors keep their order); turning the feature off deletes the rows (fields read null, no
  `field_unavailable`), and recompute re-checks the flag in its final transaction; the sweep
  stops only on limiter back-off or 3 consecutive upstream failures, skips recompute when
  nothing changed, wakes when a User-Agent is saved. First sweep can fire a burst of screen
  alerts (same as fundamentals). Follow-ups: Postgres path and live SEC fill untested, watchlist
  columns.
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
