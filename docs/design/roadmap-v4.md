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

### D5a Position-size calculator — `done` 2026-12-16

Account size + risk % (or fixed amount) → shares, from the Long/Short position drawing or a
small dialog; account size can come from a portfolio.

Design (2026-12-16). The position drawing already sizes: `positionStats` in
`packages/engine/src/drawings/tools/position-common.ts` turns accountSize · risk (% or currency) ·
lotSize into a fractional `qty`. Missing: whole units, position value, shared defaults, an account
size taken from a portfolio, and a calculator outside the chart.

- Engine: new style key `wholeUnits` (bool, default `true`) → `qty = floor(raw)`; `PositionStats`
  gains `positionValue` (entry · qty · lot) and `accountPercent` (positionValue / accountSize · 100,
  NaN when accountSize ≤ 0). Profit/loss amounts use the rounded qty. Stats box adds
  `Value: … (x% of account)` (non-compact only). Property `Whole units` in the Inputs group.
  Old drawings without the key fall back to the default via the existing style merge — check.
- Web `apps/web/src/sizing/`: `prefs.ts` zustand persist store (pattern of `overview/prefs.ts`,
  `parseSizingPrefs` validator): `accountSource: 'manual' | 'portfolio'`, `accountSize`,
  `portfolioId | null`, `risk`, `riskUnit`, `lotSize`, `wholeUnits`. Local to the browser.
  `calc.ts` pure: `sizePosition({ entry, stop, target?, account, risk, riskUnit, lotSize,
wholeUnits })` → side (long when stop < entry), qty, riskAmount, positionValue,
  accountPercent, lossAmount, profitAmount / riskReward when a target is given; reuses
  `positionStats`. Invalid input (entry = stop, non-positive account) → `null` + reason.
- New position drawings take accountSize/risk/riskUnit/lotSize/wholeUnits from the sizing prefs
  (portfolio source → last known portfolio total value, kept in prefs as `portfolioValue` +
  `portfolioValueAt` and refreshed whenever the dialog shows a live valuation).
- Dialog `position-size` (`DialogHost` + `DialogId`, `ui/Modal`, `dialogs/controls`): account
  source segmented (Manual / portfolio picker showing `valuate().totals.totalValue` in base
  currency via `useValuation`), risk + unit, lot size, whole units, entry / stop / optional
  target (prefilled from the selected position drawing, else last price of the active symbol
  with blank stop). Output: side, qty, position value, % of account, risk amount, R:R. Buttons:
  **Save as defaults** (writes prefs) and, when opened on a position drawing, **Apply to drawing**
  (writes the five inputs into its style). Warn when position value > account (needs margin).
- Command `trade.positionSize` "Position size calculator" with a free Alt+Shift shortcut, plus a
  "Size position…" entry in the position drawing's context menu if such menu hooks exist.
- Tests: engine positionStats (whole units, value, percent), `calc.test.ts`, `prefs.test.ts`.

### D5b Plan → journal → transaction — `done` 2026-12-16

"Plan trade" from the position drawing creates a journal entry pre-filled with entry, stop,
target and screenshot; marking it filled creates the portfolio transaction.

Design (2026-12-16). The journal exists (portfolio-scoped `journal_entries`: setup, tags, stop,
r_multiple, transaction_id, note_id, one DB screenshot), but has no plan fields or status.

- Migration (down `e5a7c1b94d02`) adds nullable columns to `journal_entries`: `status`
  (`planned` | `filled` | `cancelled`; NULL = ordinary entry, behaves as today), `side`
  (`long` | `short`), `entry_price`, `target`, `quantity`. API camelCase: `status`, `side`,
  `entry`, `target`, `quantity` on `JournalEntry` and optional (default null) on `JournalIn`.
  Validation: enums, prices/quantity > 0 when set; `planned` needs side + entry + stop. PUT
  replaces all fields, so web `draftFromEntry`/`draftToIn` must round-trip the new fields (or an
  edit wipes the plan) — test this.
- "Plan trade…" in the position drawing context menu (next to "Size position…") and a button in
  the position-size dialog open `PlanTradeDialog`: portfolio picker (default active), symbol
  (chart), side from the drawing type, entry/stop/target from points 0/2/1, quantity from
  `positionStats` (whole units, editable), setup, tags, note text, "Attach chart screenshot"
  (on by default: `takeScreenshot` cropped around the drawing as in `ai/image.ts` → Blob →
  `putScreenshot` after create; failure of the upload keeps the entry and shows a toast).
  Creates the entry with `status: 'planned'` through the store (`addJournalEntry`).
- Journal tab/editor: planned entries get a "Planned" badge and a plan line (side, entry, stop,
  target, qty, R:R); filter chips All · Planned · Filled · Cancelled. Actions: **Mark filled…**
  and **Cancel plan**. Editor shows/edits the plan fields when status is set.
- Mark filled (long): opens the existing composer (`openComposer('buy', prefill)` →
  TxFormDialog) prefilled with symbol, qty, price = planned entry, time now; on successful
  create the entry is patched to `status: 'filled'`, `transactionId` = new tx id (so the existing
  R-multiple logic applies). Needs a small "on created" callback on the composer. Cancelling the
  composer leaves the plan unchanged. Short plans: the ledger has no short positions
  (`noPosition`), so "Mark filled" for shorts only sets the status (no transaction) and says so.
- Tests: pytest (new fields CRUD, validation, NULL status legacy entries unchanged), web
  journalDraft round-trip, plan-from-drawing pure builder (`planFromPosition` in sizing or
  portfolio), store fill flow (composer callback patches the entry).

### D5c Read-only broker sync — `done` 2026-12-17

Pull transactions from Alpaca and IBKR Flex queries instead of CSV export/import. No order
placement.

Design (2026-12-17). The CSV import already does everything after "rows": `TxImportBody` →
`parse_import_rows` → externalId dedupe → `import_batch` with undo. Sync = server-side fetch +
map to the same `TxIn` rows + the same import path. Data flows server-side because the browser
must not hold broker secrets.

- Credentials: new table `broker_connections` (migration, down `a8c3f5d17b60`): `id`,
  `owner_id`, `portfolio_id` (FK cascade), `broker` (`alpaca` | `ibkr`), `label` (≤80),
  `config` JSON (non-secret: Alpaca `paper` bool; IBKR `queryId`), `secret_enc` (Text, base64
  AES-256-GCM of a JSON blob: Alpaca `keyId`+`secretKey`, IBKR `token`), `secret_hint` (last 4),
  `auto_sync` bool, `cursor` (Alpaca: last synced date), `last_sync_at`, `last_status`
  (`ok` | `error`), `last_error` (≤500, never contains secrets), `last_batch`, `last_result`
  JSON, timestamps. Ownership through the portfolio like transactions.
- `services/brokers/secretbox.py`: AESGCM (`cryptography`, already a dep via pyjwt[crypto]),
  random 12-byte nonce, key = new setting `broker_secret_key` (SecretStr, base64 32 bytes) else
  HKDF-SHA256 of `auth_secret` (info `tickerglass-broker`) else a random key file created 0600
  next to the DB / in the app data dir (find what backups or the DB URL use). Wrong key →
  `SecretUnavailable` → connection shows "re-enter credentials". Secrets never returned by the
  API, never logged, `repr=False` everywhere.
- Shared import core: move the body of `routes/portfolio.py import_transactions` into a userdata
  function `import_rows(session, portfolio, rows, *, source, dry_run)` → `TxImportResult`, used
  by both the route and sync. `_SOURCE` / `_IMPORT_SOURCE` accept `sync:<broker>` too
  (transaction `source` = `sync:alpaca` / `sync:ibkr`).
- `services/brokers/alpaca.py`: hosts `api.alpaca.markets` / `paper-api.alpaca.markets` only
  (https, redirects off, via `providers/http.py`), headers `APCA-API-KEY-ID` /
  `APCA-API-SECRET-KEY`. `check()` = `GET /v2/account` (401/403 → bad credentials; returns
  `currency`). `fetch(after)` = `GET /v2/account/activities?direction=asc&page_size=100
[&after=cursor-3d]`, paginate with `page_token` = last id, stop on short page, cap 200 pages.
  Mapping (pure `map_activity` → TxIn dict | Skip(reason)): `FILL` buy/sell → buy/sell, qty/price
  from the activity itself (each partial fill is its own row), externalId `alpaca:<id>`;
  `sell_short` → skip ("short"); `DIV`/`DIVCGL`/`DIVCGS`/`DIVROC`/`DIVFT` → dividend
  (amount = net_amount); `DIVNRA`/`DIVTW`/`DIVFEE` (negative) → mirror what the IBKR CSV mapper
  does with withholding tax; `CSD` → cashIn, `CSW` → cashOut, `FEE`/`CFEE` → fee, `INT` →
  interest; anything else (SPLIT, SPIN, JNL*, REORG, options) → skip counted by type. Currency
  from `/v2/account`. Cursor = max activity date after a successful import.
- `services/brokers/ibkr_flex.py`: `SendRequest?t=&q=&v=3` on
  `ndcdyn.interactivebrokers.com/AccountManagement/FlexWebService/`, then `GetStatement` on the
  returned `<Url>` (must be https `*.interactivebrokers.com`, else default host) with
  `q=<ReferenceCode>`; retry on ErrorCode 1019/1001 (5 s, up to 2 min), 1018 → rate-limited
  error; other Fail → error with IBKR's message. User-Agent `TickerGlass/<version>`. XML parsed
  with the same hardened approach as `services/sec/form4.py` (no DTD/entities). Mapping MUST
  match `packages/portfolio/src/csv/brokers/ibkr.ts` semantics, especially the externalId
  format, so switching from CSV to sync does not duplicate rows: `Trade` with assetCategory
  STK/ETF (and `levelOfDetail` absent or `EXECUTION`) → buy/sell, |quantity| · multiplier
  handling as the CSV mapper, price `tradePrice`, fee `|ibCommission|` (when its currency matches,
  else as the CSV mapper), currency; `CashTransaction` types mapped like the CSV mapper
  (Dividends / Payment In Lieu → dividend, Withholding Tax, Deposits/Withdrawals → cashIn/cashOut
  by sign, interest, Other Fees → fee). dateTime formats: `yyyyMMdd`, `yyyy-MM-dd`, `MM/dd/yyyy`
  with optional time `HHmmss` / `HH:mm:ss` after `;`, space or `,`; timezone as the CSV mapper.
  The Flex query's own period decides the window; dedupe makes repeated syncs idempotent.
  Unknown attributes are ignored; missing required ones → skip with reason.
- `services/brokers/sync.py` `sync_connection(conn, *, dry_run=False)`: decrypt → fetch (in a
  thread) → map → `import_rows(source='sync:<broker>')` → store result/batch/cursor/status.
  Per-connection asyncio lock (409 when busy). Skip reasons aggregated `{reason: count}`. An
  invalid mapped row should not happen; if `import_rows` rejects rows, record error, write
  nothing.
- `services/brokers/job.py` `BrokerSyncJob` (pattern of `FilingAlertJob`, Lease `broker-sync`):
  every `broker_sync_interval_hours` (setting, default 12, 0 = off) syncs `auto_sync`
  connections that are due, one at a time, errors recorded per connection.
- Routes `routes/brokers.py` under `/api/portfolios/{pid}/brokers`: `GET` list (no secrets:
  hint, status, last result), `POST` create (validates: Alpaca `check()`; IBKR stores without a
  call), `PATCH /{cid}` (label, autoSync, config, optional new credentials → re-validate),
  `DELETE /{cid}`, `POST /{cid}/sync` body `{dryRun}` → `{result: TxImportResult, skipped:
{reason: n}, fetched}`. Rate limit: one manual sync per connection per 60 s.
- Web: `api/brokers.ts`; `portfolio/BrokerSyncDialog.tsx` opened from the PortfolioPanel menu
  ("Broker sync…"): list connections (broker, label, hint, last sync time/status/error,
  auto-sync toggle, Sync now, Preview (dry run), Remove), add form per broker (Alpaca: key id,
  secret, paper toggle, warning that Alpaca keys can trade so we only call read endpoints;
  IBKR: Flex token + query id, short how-to: Activity Flex Query with Trades (Execution) + Cash
  Transactions, date format yyyyMMdd;HHmmss). After a sync: toast "x added, y already there,
  z skipped" with **Undo** (existing `undoImportBatch`) and store reload of transactions.
- Tests: pytest with stubbed HTTP — secretbox round-trip / wrong key; Alpaca mapping (fill,
  partial fills, sell_short skip, dividend, withholding, cash, unknown), pagination + cursor;
  Flex XML fixtures (two date formats, non-STK skip, levelOfDetail filter, cash types) and
  externalId equal to the CSV mapper's for the same trade; 1019 retry then success; routes CRUD
  - ownership + secret never in responses; sync idempotent (second run creates 0); import route
    unchanged after the refactor; job only syncs auto_sync + due. Web: dialog test with mocked API.
- Unverified: IBKR docs block automated fetches, so error codes/attributes come from memory +
  community fixtures; parser is lenient, needs a check against a real Flex statement.

Built (2026-12-17): migration `b9d4e2a6c831` (down `a8c3f5d17b60`), `services/brokers/`
(secretbox, base, alpaca, ibkr_flex, sync, job), `routes/brokers.py`, shared
`import_transaction_rows` in userdata/portfolio.py, web `api/brokers.ts`,
`portfolio/brokerSync.ts`, `portfolio/BrokerSyncDialog.tsx`. Review changes: GET list returns
`{connections, autoSyncHours}`; credentials refused (503) unless `BROKER_SECRET_KEY` or
`auth_secret` gives a stable key (or the `.broker_key` file next to the DB can be written);
AES-GCM bound to the connection id; Alpaca hint = key id; new Alpaca credentials and undo of a
sync batch reset the cursor (full refetch, dedupe); invalid broker rows counted as
`invalid row` instead of failing the sync; 7-day Alpaca lookback, `truncated` flag at 200 pages;
manual sync 60 s / preview 10 s gaps (not consumed on busy/bad credentials); job heartbeat
renews the `broker-sync` lease; 422 bodies on `/brokers` paths drop `input`/`ctx`; IBKR STK only
(CSV parity, ids `ibkr:t:<tradeID>`). Release note: set `BROKER_SECRET_KEY` (base64 of 32
bytes) on multi-worker deployments.

---

## D6 AI extensions

### D6a Saved conversations — `done` 2026-12-17

Keep Ask AI threads per symbol (open follow-up from local-ai.md §6).

Today: `ai/store.ts` `byChart: Record<chartId, Conversation>` in memory only, `{messages: UiMessage[],
contextKey}`; cleared only by the trash button; symbol change only triggers a new brief, old
messages stay in the same thread. Lost on reload.

Design:

- Table `ai_conversations` (migration down `b9d4e2a6c831`): `id` (client-made id, same shape as
  other userdata ids, PK with owner like notes), owner mixin, `symbol` String(64), `title`
  String(120), `model` String(200) nullable, `messages` JSON, `message_count` int,
  `created_at`, `updated_at`. Index (owner_id, symbol, updated_at). Owner purge / isolation same
  as notes. Max 300 conversations per owner: an upsert that creates the 301st deletes the oldest
  by `updated_at`.
- Stored messages are a slim copy of `UiMessage`: `id, role, text, content, context (label,
tokens, trimmed, images count — `context.text`dropped, the brief stays in`content`),
thinking (≤ 20 000 chars), status, error, model, stats, toolCalls, toolName, ok`. Never
  `images`, `changes`, `changesUndone`, `screenerSpec`, `alertForm`. Server also strips
  `images`/`changes` keys defensively. Streaming messages saved as `stopped`.
- API, router `routes/ai_conversations.py`, prefix `/ai/conversations`, sign-in
  (`OwnedSessionDep`), works when AI is off (history stays readable):
  - `GET ?symbol=&limit=50` (max 300) → `{items: [{id, symbol, title, model, messageCount,
createdAt, updatedAt}]}` newest first, no messages. `symbol` filter is exact (uppercased).
  - `GET /{id}` → summary + `messages`. 404 for other owners.
  - `PUT /{id}` upsert `{symbol, title, model?, messages}`; `messages` ≤ 400 items, serialized
    ≤ 2 000 000 bytes → 413; title trimmed, empty → 422. Returns summary. `createdAt` kept on
    update.
  - `PATCH /{id}` `{title}` → summary. `DELETE /{id}` → 204. `DELETE ?symbol=` clears all of a
    symbol (204).
- Web:
  - `Conversation` gains `id` (new id per thread), `symbol`, `savedAt?`. Active thread is still
    per chart. When the chart's symbol changes and the current thread has messages for another
    symbol, the panel starts a fresh thread for the new symbol (old one is already saved) and
    shows a "Resume last chat · <relative date>" chip when a saved thread for the new symbol
    exists (one list call, cached per symbol 60 s).
  - Autosave: after each answer settles (done/stopped/error) and after undo, debounced 1 s,
    `PUT` the slim copy. Title = first user question, trimmed to 80 chars. Pref
    `saveConversations` (default true) in `ai.prefs`; off → nothing saved, no resume chip; the
    History popover still lists saved threads (read-only list call) with a "Saving is off" note.
    Failure → quiet, retry on next settle; never blocks chat.
  - Panel header: "History" button → popover list for the current symbol (toggle "All
    symbols"), each row title · relative time · message count, rename and delete; "New chat"
    button (replaces the trash button; trash in popover row = delete saved). Opening a thread
    loads messages, `contextKey = null` (so the next question sends a fresh brief + image),
    and tool chips show without undo.
  - Opening a thread for another symbol from "All symbols" asks to switch the chart symbol
    (switch, or open read-only? → switch the chart, keep it simple).
  - Strings hardcoded like the rest of AiPanel.
- Backups: whole sqlite file, nothing to register; add `ai_conversations` to the 'older backup'
  fixture drops in `test_backups_restore.py`.
- Tests: pytest (CRUD, isolation, 404 cross-owner, size/count limits, cap pruning, strip of
  images, symbol filter, delete by symbol), web (slim serializer, autosave debounce + pref off,
  symbol-switch fresh thread + resume chip, open thread resets contextKey, api client).

Shipped: migration `c1e5f7a39d42`, `userdata/aiconv.py` (server slim), `routes/ai_conversations.py`
(PUT id owned by another user → 409); web `ai/conversations.ts` (per-id write queue shared by
PUT/PATCH/DELETE, saved fingerprint skips unchanged threads, 413 → retry once with newer half,
pending-symbol marker so a thread opened for another symbol survives the chart switch, ask blocked
while switching), `conversationsApi.ts`, `HistoryMenu.tsx`, `ResumeChip.tsx`, "Save" toggle in the
composer tools row. Client keeps the last 400 messages; a thread saves once it has an answer.

### D6b Journal coach — `done` 2026-12-17

AI reads journal + portfolio stats (win rate by setup, tag, weekday, hold time, R multiples) and
points out patterns. Stats computed in code, the model only explains them.

Today: journal entries (`journal_entries`: setup, tags, stop, r_multiple override, status, side,
entry/target/quantity, transaction_id → one buy) have no aggregate anywhere; win rate / expectancy
exist only in packages/backtest. `r.ts` `closedLotsForTx` + `rMultiple` give per-entry R;
`ClosedLot` {openTxId, closeTxId, quantity, openPrice, closePrice, splitFactor, pnl, openTime,
closeTime} gives P&L and hold time. Ask AI is chart-bound (brief from chart, server-side system
prompt in `ai/prompt.py`, `POST /ai/chat` NDJSON); no non-chart AI entry point on the web.

Design:

- **Trades** (packages/portfolio `journalStats.ts`, pure): a trade = one buy tx with closed lots,
  grouped by `openTxId` from a FIFO ledger of the portfolio's txs (same source `entryR` /
  `lotsByOpenTx` use; if `closedLots` is empty under `costMethod: 'average'`, stats build their
  own FIFO ledger — trade matching needs lots). Per trade: symbol, openTime (buy time), closeTime
  (last closing sell), closed qty, open qty left, pnl (sum, net of fees), currency, R (`rMultiple`
  with the linked entry's stop/override, else null), hold days (qty-weighted mean of
  closeTime − openTime), journal entry (setup, tags, side, stop) when one links to the buy.
  `state`: `closed` (no open qty left, eps 1e-9) or `partial`. Stats use `closed` trades only;
  `partial` and `open` (filled entries with no closed lot) are counted, not scored.
- Short entries (ledger has no shorts): included only with a manual `r_multiple`; win = R > 0,
  no P&L, no hold time. Cancelled entries excluded; planned entries counted for discipline only.
- Scope: `journaled` (default; trades whose buy is linked by an entry, plus R-override shorts) or
  `all` (every closed trade in the ledger; unjournaled trades go in setup bucket "(no journal)").
- **Metrics** per group: n, wins (pnl > 0, or R > 0 when no pnl), win rate, avg R and expectancy
  R (over trades with R; `nR` shown), avg win R / avg loss R, profit factor (Σ positive pnl /
  |Σ negative pnl|; on R when P&L currencies are mixed), total pnl (omitted when currencies mixed
  → `mixedCurrency: true`), avg hold days, best / worst trade (symbol, R or pnl). Groups: overall,
  by setup, by tag (an entry counts in each of its tags), by weekday of buy (local tz, Mon–Fri +
  "weekend"), by hold bucket (≤ 1 d, 2–5 d, 6–20 d, 21–60 d, > 60 d), by side. Each group flags
  `small: n < 5`.
- Discipline block: entries with stop set %, plans planned / filled / cancelled counts, trades with
  R < −1.2 ("lost more than planned"), max consecutive losses (by close time), avg hold of winners
  vs losers.
- **Journal tab**: header toggle `List · Stats`. Stats view = scope select + overall cards (trades,
  win rate, expectancy R, profit factor, total P&L) + group tables (setup, tag, weekday, hold,
  side; sortable by n / win rate / avg R; small groups dimmed with "few trades" hint) +
  discipline block + coach card. Empty state when no closed trades. Instrument Glass style like
  the Analysis tab. Strings via i18n `en.ts` like the rest of portfolio.
- **Coach** (needs AI on; card hidden behind "AI is off" note otherwise):
  - `coachBrief(stats, {portfolioName, scope})` (web, pure) → plain text ≤ ~2 500 tokens:
    overall, discipline, each group table as compact lines (`setup Breakout: n 12, win 58%,
avgR 0.41, PF 1.8, hold 6.2d`), small groups marked `(few trades)`, groups beyond 12 rows cut
    by n. No symbols list beyond best/worst; no notes text.
  - Server: `POST /ai/chat` gains `purpose: "chart" | "coach"` (default `"chart"`). `coach` →
    `tools` must be empty/absent (422 otherwise), system prompt `COACH_PROMPT` in `ai/prompt.py`
    instead of the chart prompt; everything else (rate limit, one active answer, backends, cloud)
    unchanged. Prompt: explain patterns using only the numbers given, cite them, say when a
    sample is too small, no invented stats, no buy/sell advice for symbols; answer as 3–6 short
    bullet observations then 1–2 concrete experiments to try; follow-ups answered briefly.
  - Web: "Coach me" button → `streamChat({model: resolveModel(), messages: [{role:'user',
content: brief + "\n\nQuestion: What patterns do you see in my trading?"}], purpose:'coach'})`;
    answer streams into the card via `Markdown.tsx`; Stop button; follow-up input keeps a small
    in-memory thread (max 10 turns; not saved, not in AI history). Thread resets when portfolio
    or scope changes; a stale marker shows when stats changed since the answer. Card shows the
    model name and, for cloud connections, "Your journal stats are sent to <connection>".
- Tests: packages/portfolio journalStats (grouping by openTxId, partial vs closed, R override
  shorts, cancelled excluded, weekday local tz, hold buckets, mixed currencies, small flag,
  discipline counters, scope all vs journaled); web coachBrief (content + size cap), stats view
  render + scope switch, coach stream (mock streamChat: purpose sent, stop, follow-up, reset on
  scope change, AI off note); pytest (`purpose: coach` → coach system prompt, tools rejected 422,
  default purpose unchanged, unknown purpose 422).

Shipped: `packages/portfolio/src/journalStats.ts` (`computeJournalStats`, own FIFO ledger; profit
factor with no losses → `pfInfinite` shown as ∞; `pnlN` when R-only shorts mix in; two entries on
one buy → entry with stop/R override wins, then oldest; orphaned transaction ids ignored; one
`avgR` field labelled Expectancy); web `portfolio/{coachBrief,coach}.ts`, `CoachCard.tsx`,
`JournalStats.tsx` (stays mounted across the List ⇄ Stats toggle); `streamChat` `purpose`; server
`COACH_PROMPT` + `ChatRequest.purpose`. Stale follow-ups keep the brief the answer was based on;
429 → friendly "answer still running" note; a failed fresh ask keeps the old thread.

### D6c Earnings recap and watchlist review — `done` 2026-12-18

One-click AI summary after an earnings report (fundamentals + price reaction) and a review pass
over a watchlist.

Today: earnings come only from `GET /events/{symbol}` (`earnings: [{t, epsEstimate, epsActual,
surprisePercent}]`, provider-dependent, no revenue estimates, 6 h cache); quarterly statements
from `GET /fundamentals/{symbol}` (`financials.quarterly.income {periods, rows, availableAt?}`,
row names provider-dependent). Web: `events/api.ts fetchEvents`, `symbolInfo/api.ts`
`eventsCache` / `fundamentalsCache`, daily bars via `feed.getBars({symbol, interval:'1d', to,
limit})`. Watchlists: `watchlist/types.ts`, `commands.ts listSymbols(ref)`, live quotes in
`useQuoteStore`, bulk table fields from `GET /screener/snapshot?symbols=` (≤ 200, DB only).
D6b set the pattern: brief built in code, `POST /ai/chat` with a `purpose` → fixed system prompt,
no tools, in-memory follow-up thread (`portfolio/coach.ts`, `CoachCard.tsx`).

Design:

- **Server**: `ChatRequest.purpose` → `"chart" | "coach" | "earnings" | "watchlist"`. Prompt map
  `PURPOSE_PROMPTS` in `ai/prompt.py` (`COACH_PROMPT`, new `EARNINGS_PROMPT`, `WATCHLIST_PROMPT`);
  every non-chart purpose rejects non-empty `tools` with 422 ("this request type does not use
  tools"). Rest of `/ai/chat` unchanged (rate limit, one active answer, cloud).
  - `EARNINGS_PROMPT`: recap one earnings report using only the numbers given; open with a one-line
    verdict (beat / miss / in line on EPS, and how the stock reacted vs SPY); then 3–5 bullets on
    the reaction (gap vs close, follow-through, volume), the quarterly trend (revenue / EPS growth,
    margins) and the beat/miss history; end with 1–3 "things to watch" from the data; say when a
    field is missing or timing is unknown; no buy/sell advice, no price targets, no invented
    guidance or quotes from the call. Follow-ups brief.
  - `WATCHLIST_PROMPT`: review a watchlist using only the table given; start with the overall
    picture (how much of the list is in an uptrend, sector concentration, today's tone), then
    standouts with their numbers (strongest / weakest momentum, overbought / oversold RSI, unusual
    relative volume, near 52-week high / low, insider buying, earnings in the next 7 days), then
    "worth a closer look": 3–6 symbols each with the numeric reason; say when rows lack data;
    no buy/sell advice. Follow-ups brief; may reference any symbol in the table.
- **Shared web pieces** (refactor of D6b, behaviour unchanged):
  - `ai/briefThread.ts`: generic `createBriefThread({purpose})` (state `{turns, busy, error,
rateLimited, answeredBrief}`, `ask({model, brief, question, fresh, numCtx?})`, `stop`,
    `reset`, `MAX_BRIEF_TURNS = 10`, brief prepended to the first question only, stale follow-ups
    keep `answeredBrief`). `portfolio/coach.ts` keeps its exports as thin wrappers so existing
    tests pass.
  - `ai/BriefCard.tsx`: generic card (AI-off note, model name, cloud note "… sent to
    <connection>", ask button, streaming `Markdown`, Stop, stale marker, follow-up input,
    429 note). Props: `brief`, `resetKey`, `purpose`, `question`, `labels` (title, ask, cloud
    note text), `testIdPrefix`. `CoachCard` becomes a wrapper keeping its `coach-*` test ids.
  - `streamChat` `purpose` type → named `AiPurpose`.
- **Earnings recap** (symbol info panel, new `EarningsRecap` section after `FilingsSection`):
  - Pure `symbolInfo/earningsModel.ts` (`earningsRecap.ts` would clash with `EarningsRecap.tsx`
    on case-insensitive filesystems):
    - `lastReport(earnings, now)` → latest event with `epsActual != null` and `t ≤ now`; null →
      section hidden (crypto, ETFs, providers without earnings).
    - Timing from `t` in America/New_York: before 09:30 → `bmo` (reaction session = report
      date), ≥ 16:00 → `amc` (reaction = next session), exactly 00:00 or between → `unknown`
      (reaction = first session on/after report date, flagged).
    - `reaction(bars, spyBars, report)`: prior close (session before reaction day), gap %
      (reaction open vs prior close), day % (reaction close vs prior close), SPY day % and excess
      (day % − SPY day %), drift 5 sessions (close of reaction+4 vs prior close; null if not yet
      available), volume ÷ 20-session avg before the report. Missing bars → null fields.
    - `quarterTrend(fundamentals, report)`: last ≤ 5 quarters from `financials.quarterly.income`
      whose `availableAt` (when present) ≤ report t + 7 days; revenue / net income / diluted EPS
      via alias lists (`Total Revenue`, `Revenue`, `TotalRevenue`… ; `Net Income`, `NetIncome`… ;
      `Diluted EPS`, `EPS Diluted`, `DilutedEPS`…), missing rows skipped; YoY for the latest
      quarter when 5 quarters exist, QoQ otherwise; net margin. Plus `info` trailingPE /
      forwardPE / profitMargins when present.
    - `epsHistory(earnings)`: last ≤ 8 reported quarters, beats / misses / in line (|surprise|
      < 1 %), avg surprise.
    - `earningsBrief({symbol, name, report, reaction, trend, history, currency})` → plain text
      ≤ 6 000 chars, `n/a` for missing values, timing label.
  - Section UI: header "Earnings · <date> (<before open | after close | timing unknown>)"; row of
    stats (EPS actual vs est, surprise %, gap %, day %, vs SPY, 5-day drift, rel volume); collapsed
    "Recap with AI" `BriefCard` (purpose `earnings`, question "Recap this earnings report.",
    resetKey `symbol|report.t`). Data via existing caches (`eventsCache`, `fundamentalsCache`)
    plus daily bars for the symbol and SPY (limit ~60 sessions, `to` = report + 10 sessions);
    fundamentals and bars loaded only when the section is visible (it renders after Filings, so
    lazy via IntersectionObserver or on expand). Instrument Glass style, i18n `en.ts`.
- **Watchlist review**:
  - Entry points: `listActionItems(ref)` gains "Review with AI" (covers sidebar list switcher and
    the page header More menu); `bulkRowMenu` gains "Review selected with AI". Both open
    `dialogs/WatchlistReviewDialog` via DialogHost with `{title, symbols}` (flag lists work —
    title = flag colour name). Hidden when AI is off? No: shown, dialog shows the AI-off note.
  - Pure `watchlist/reviewBrief.ts`: `reviewRows(symbols, quotes, snapshot, meta)` → per symbol
    `{symbol, section?, flag?, last, chg%, perf1w, perf1m, perf3m, perfYtd, rsi14, pctVsSma50,
pctVsSma200, relVol, pctOffHi52, pctOffLo52, sector, daysToEarnings, insiderNetValue90d}`
    (snapshot field ids verified against `services/screener/fields.py`; non-equities get quote
    fields only). `reviewBrief(rows, {title, asOf})` → aggregate block (count, % above SMA200,
    % above SMA50, median perf1m, today advancers/decliners, sector counts top 6, earnings ≤ 7 d
    list) + compact table rows (pipe-separated, rounded) ≤ 60 rows in list order; rows beyond 60
    listed only by symbol + perf1m ("N more not in table"); cap `MAX_REVIEW_CHARS = 10 000`.
  - Dialog: list title, symbol count, as-of time, "Show data" toggle (the table as sent),
    `BriefCard` purpose `watchlist`, question "Review this watchlist.", resetKey = title + sorted
    symbols hash. Snapshot fetched once on open (cap 200 symbols per request, chunk if more);
    quotes from `useQuoteStore` with a one-shot `/quotes` fetch for missing symbols. Not saved
    to AI history (same as coach).
- Tests: pytest (each purpose → its prompt, tools 422 for every non-chart purpose, unknown 422,
  chart default unchanged); web briefThread (moved coach tests still pass), earningsRecap (timing
  bmo/amc/unknown across DST, reaction math incl. missing SPY / not-yet drift, availableAt filter,
  alias rows, history counts, brief cap), EarningsRecap render (hidden without report, stats row,
  AI card purpose), reviewBrief (aggregates, non-equity rows, truncation beyond 60, char cap),
  WatchlistReviewDialog (purpose sent, menu entries present in list + bulk menus).

Shipped: server `PURPOSE_PROMPTS` (`EARNINGS_PROMPT`, `WATCHLIST_PROMPT`; any non-chart purpose
rejects tools); web `ai/briefThread.ts` + `ai/BriefCard.tsx` (own `.ai-brief-btn`, CoachCard wraps
it), `AiPurpose`; `symbolInfo/earningsModel.ts` (`buildRecap`, reaction null when the first
session is > 5 days after the report, `sessionOpen` → intraday hint with rel. volume / drift
nulled), `EarningsRecap.tsx` (section closed by default = lazy bars + fundamentals; separate
`quarterlyCache`; UTC-midnight times = timing unknown; "SPY data unavailable" hint);
`watchlist/{reviewBrief,review}.ts` (`uniqueSymbols`, `reviewMeta` section + flag tags, title /
sector names clipped to 60, greedy "… +K more" tail, rows without quote / screener counts),
`dialogs/WatchlistReviewDialog.tsx` (quotes fetched 3 chunks in parallel, stop on close). Row
right-click stays the single-row menu; selection review is under the bulk Actions… button.
Assumes US listings (NY sessions, SPY benchmark).

---

## D7 Leftovers and reach

### D7a Options strategy builder — `done` 2026-12-18 (v3 B4 leftover)

Multi-leg builder on the options chain with payoff diagram, breakevens and max profit/loss.

Today: `GET /options/{symbol}?expiry=` (Yahoo, demo; others 501) → `{symbol, currency, spot,
expiries[], expiry, calls[], puts[], summary}`, contracts `{contract, strike, last, bid, ask,
change, volume, openInterest, iv (fraction), itm}` — no greeks, no multiplier. Web
`options/OptionsPanel.tsx` (navigator section `options`; tabs `chain | smile` in
`options/prefs.ts`), `ChainTable` has no row/cell click, `cachedOptions(symbol, expiry)` in
`options/api.ts`, SVG charts hand-rolled (`options/SmileChart.tsx` is the template). No
Black-Scholes in web or packages (only private `_bs_price` in the demo provider). Portfolio has
no option transactions — out of scope.

Design (web only, no backend change):

- **Pure math** in `apps/web/src/options/strategy/` (contract between the two implementers):
  - `types.ts`: `LegKind = 'call' | 'put' | 'stock'`; `Leg {id, kind, qty (signed: + long,
− short; contracts for options, shares for stock), strike? (options), expiry? ('YYYY-MM-DD',
options), premium (entry price per share/unit, ≥ 0), iv? (fraction, options)}`;
    `Strategy {id, name, symbol, legs, multiplier (default 100), createdAt, updatedAt}`;
    `PricingEnv {spot, rate (fraction, default 0.04), now (unix s)}`.
  - `bs.ts`: `normCdf`, `normPdf`, `bsPrice({S, K, T (years), vol, r, call})`,
    `bsGreeks(...)` → `{delta, gamma, theta (per calendar day), vega (per 1 vol point)}`.
    T ≤ 0 or vol ≤ 0 → intrinsic value, greeks of the intrinsic (delta 0/±1). No dividends.
  - `payoff.ts`:
    - `legValueAt(leg, price, atSec, env, multiplier)` → position value in currency at time
      `atSec` (expired options = intrinsic; unexpired = `bsPrice` with leg iv, time to expiry
      from `atSec`; expiry close = 16:00 America/New_York of the expiry date). P&L = value −
      entry cost (`qty × premium × mult`, stock mult 1).
    - `strategyPnl(strategy, price, atSec, env)`; `curve(strategy, env, atSec, range, n=241)` →
      `{x, y}[]`.
    - `firstExpiry(strategy)`; `expiryAnalysis(strategy, env)` at the first expiry: legs expiring
      then are piecewise linear (kinks at their strikes); later-expiry legs priced by BS →
      for single-expiry (+ stock) strategies compute exactly from kinks + end slopes:
      `{maxProfit: number | 'unlimited', maxLoss: number | 'unlimited', breakevens: number[]}`
      (slope beyond the top strike > 0 → unlimited profit, < 0 → unlimited loss; price 0 bound is
      finite). Multi-expiry: numeric over a dense grid 0 … 4 × spot, flagged `approx: true`,
      unlimited when the edge slope keeps growing.
    - `netCost(strategy)` (debit > 0, credit < 0); `netGreeks(strategy, env)` (sum × qty × mult;
      stock delta = qty); `probProfit(strategy, env, vol)` at first expiry: lognormal with the
      ATM iv of the first expiry, μ = r, integrate over the P&L > 0 intervals (labelled
      "approx.").
    - `priceRange(strategy, env, expectedMove?)` → `[lo, hi]` covering spot ± max(3 × expected
      move, strike span + 15 %), lo ≥ 0.
  - `templates.ts`: `TEMPLATES` (long call, long put, covered call, protective put, bull call
    spread, bear put spread, bull put spread, bear call spread, long straddle, long strangle,
    short strangle, iron condor, iron butterfly, long call butterfly, calendar call spread) and
    `buildTemplate(id, chain, opts: {qty, width (strike steps), farChain?})` → `Leg[]`: strikes
    chosen from the chain's strikes around spot (ATM = nearest strike), premiums = mid (bid/ask
    both > 0, else last, else BS from iv), iv from the contract. Calendar needs `farChain` (next
    expiry); disabled when there is none.
- **Store** `options/strategy/store.ts` (zustand + persist, key `tickerglass-options-strategies`,
  versioned): `draft: Strategy | null` per symbol (current builder, persisted), `saved:
Strategy[]` (max 50, oldest dropped with a toast warning), actions add/update/remove leg,
  setMultiplier, setRate, save (name), load, rename, delete, clear. Saved strategies are
  local to the device for v1 (no server sync, no migration) — noted in docs/options.md.
- **UI**:
  - `OptionsPanel` tabs → `chain | smile | builder` (prefs `tab` gains `'builder'`).
  - Chain → builder: clicking a bid cell adds a short leg at the bid, an ask cell a long leg at
    the ask (1 contract, iv from the contract, expiry = selected); a small "+ leg" toast with
    "Open builder". Cells get `role="button"`, keyboard Enter, hover style. Works in the Chain
    tab without leaving it.
  - Builder tab (`strategy/Builder.tsx`): template menu; legs table (side toggle Buy/Sell, qty,
    type, expiry select from `expiries`, strike select from the leg's expiry chain, premium input
    with "mid" reset, iv shown, remove); add stock leg; summary chips: net debit/credit, max
    profit, max loss (or "Unlimited"), breakevens, prob. of profit (approx.), net Δ Γ Θ/day
    ν; `PayoffChart.tsx` SVG: P&L vs price, curves at first expiry (solid), today (dashed) and
    at a slider date (days from now → first expiry), zero line, spot marker, breakeven ticks,
    profit/loss area tint (Instrument Glass colours), hover crosshair with price + P&L for each
    curve, keyboard-accessible via a readout; settings: multiplier, rate %; saved strategies
    menu (save, load, rename, delete, list filtered to the symbol first); "Refresh prices"
    re-pulls mids/iv from the current chains. Empty state explains the chain click and templates.
  - Unsupported provider → builder still works with manual legs? No: same 501 note as the chain.
  - `nav.desc.options` stays "Chain, strikes and Greeks" (now true via the builder).
- Tests: bs (reference values, put-call parity, greeks vs finite differences, T ≤ 0 intrinsic);
  payoff (each single-expiry template's max profit / loss / breakevens vs hand values, unlimited
  detection both sides, stock leg, short call unlimited loss, credit spreads, multi-expiry
  approx flag, prob. of profit sanity: long ATM call < 0.5, short far OTM put > 0.8);
  templates (strike picking around spot, mid fallback chain, calendar disabled without far
  chain); store (persist round-trip, 50 cap, per-symbol draft); chain click → leg (side +
  premium); Builder / PayoffChart static render (summary chips, unlimited labels, empty state).

Shipped: `options/strategy/{types,bs,payoff,templates,store,fromChain}.ts`, `Builder.tsx`,
`PayoffChart.tsx`; tab label "Strategy". Templates shift ATM inward so legs get distinct strikes,
pick strikes present on the sides they use, return [] (toast "Not enough strikes…") when the
chain is too small; max profit / loss clamped ≥ 0, loss shown as "−x"; numeric breakevens
collapse flat-zero runs, capped at 8; `expirySec` memoised; legs without iv priced at 30 %.
Store sanitises legs via `parseLeg`, 40-leg cap, drafts keyed by symbol; Load of another
symbol's strategy runs `chart.setSymbol` first. Refresh prices bypasses the 60 s cache
(`fetchOptions(..., {fresh})`) and replaces hand-edited premiums (toast says so). Chain cells are
`<button class="opt-pick-btn">`. Legs table wraps to two rows per leg below 520 px (container
query); summary + chart sit above the legs. `docs/options.md` "Strategy builder". Known: chain
table still scrolls sideways at a 420 px navigator (pre-existing width); e2e
`fixtures/providers.json` lacks the `options` capability (temp specs overrode it).

### D7b Economic calendar — `done` 2026-12-22 (v3 B1 leftover)

Design (2026-12-22). US release schedule from official, keyless sources. Dates, times, reference
period and impact only: no forecast (no official source has one) and no actual / previous values
in v1. Checked with plain HTTP requests on 2026-12-22:

| Source                                                               | What                                                                      | How                                                             |
| -------------------------------------------------------------------- | ------------------------------------------------------------------------- | --------------------------------------------------------------- |
| BEA `www.bea.gov/news/schedule/ics/online-calendar-subscription.ics` | GDP, personal income / PCE, trade                                         | iCal, UTC, folded lines, `\,` escapes; through 2027             |
| Census `www.census.gov/economic-indicators/calendar-listview.html`   | retail sales, durable goods, housing starts, new home sales, construction | HTML table; `sorttable_customkey="YYYYMMDDHHMM"` in ET          |
| Fed `www.federalreserve.gov/monetarypolicy/fomccalendars.htm`        | FOMC decisions (last meeting day, 14:00 ET)                               | HTML; months like `Jan/Feb`, days like `26-27*`                 |
| Fed `www.federalreserve.gov/json/calendar.json`                      | minutes, Beige Book, industrial production                                | JSON with BOM, about 570 KB, near months only                   |
| BLS                                                                  | jobs, CPI, PPI, JOLTS, ECI, import prices, productivity                   | **403 to scripts**: checked-in table, updated once a year       |
| Rule                                                                 | weekly jobless claims                                                     | Thursday 08:30 ET, Wednesday when Thursday is a federal holiday |

Rejected: FRED (terms forbid caching), Census API and FRED API (key), ForexFactory (no permission
found), Nasdaq (timed out). We do not disguise the client to get past the BLS block.

- Backend `services/macro/`: `catalogue.py` (title pattern → slug, display name, impact
  `high|medium|low`; unknown titles are dropped; trade comes from BEA only), `parsers.py` (pure, bytes →
  events), `bls_schedule.py` (static table plus `COVERED_UNTIL`), `client.py` (https, three-host
  allowlist, no redirects, 5 MB cap, 20 s timeout), `store.py`, `job.py` (lease `macro`, daily,
  first run shortly after start, retry after 6 h on failure).
- Table `macro_events` (instance-wide): `source, slug, t` PK, `title, period, impact`. Migration after
  `c1e5f7a39d42`. Each source is replaced on its own, in one transaction, from today on; past rows stay
  for 90 days. A parse that yields nothing, or under half of the stored future rows, is a failure:
  keep the old rows, log it, record it. Per-source state (last success, error) in AppMeta.
- Setting `MACRO_CALENDAR` (default true). Off: no requests, endpoint says `enabled: false`.
- `GET /api/calendar/macro?days=1..90&impact=high|medium|low` (minimum level, default `low`) →
  `{enabled, start, end, items: [{slug, title, period, impact, t, source}], sources: [{id, ok,
updatedAt, coveredUntil}]}`, `t` unix seconds UTC, soonest first. Reads the DB only.
- Web: Calendar panel gets a `Companies · Economic` switch. Economic view: range select, impact
  filter (All · Medium+ · High), day groups by **New York** date, rows with ET time, title, period, impact
  mark (text label too, not colour alone). Stale or missing source → one quiet note line.
- Digest: section `macro` ("Economic events today | next trading day"), medium and high impact, on by
  default; stored prefs without the key read as on.
- Later: chart markers, actual / previous values (BLS API v1 allows 25 queries a day), other regions.
- Tests: parsers on trimmed real samples (fold, escapes, DST both sides, `Jan/Feb 31-1`, BOM),
  shrink guard, per-source isolation, lease, route, digest section, backup fixture for the new table;
  web day grouping across the UTC date line, filter, static render.

Shipped: migration d4a8f1c62b07, `services/macro/`, `GET /api/calendar/macro`, digest section `macro`,
web `calendar/{MacroCalendar.tsx,macroApi,macroDays,requestCache,dayLabel}`. BLS table: 72 dates of 2027,
60 confirmed by both BLS and the OMB indicator schedule, 12 JOLTS dates by BLS only. Changed from the
design: a release type that vanishes from a source keeps its stored dates and flags the source; the close
digest covers every day up to the next trading day (Good Friday releases); an open panel refetches when
the date changes. A live run stored 243 events from all sources. **Yearly task:** add the next BLS table to
`bls_schedule.py` (the job warns 45 days before it ends). Known: Fed minutes and Beige Book dates appear
only about a month ahead.

### D7c Scripts in the screener — `done` 2026-12-22 (v3 B2b leftover)

Design (2026-12-22). A **script column** is one plot output of one of the user's saved scripts, with
its inputs, evaluated on daily bars for the whole screener universe and stored. The scan then treats
it like any other number field: filter, sort, show, cross.

- **Where it runs: the alerts service**, the only place with the `isolated-vm` sandbox. The API never runs
  script code. The screener gets its **own** `ScriptHost` with its own child process, started on demand
  and disposed when idle: a slow screener script must not put the same script's alerts on hold. One column
  at a time, process cap 256 MB (`ALERTS_SCREENER_PROCESS_MB`); compose `mem_limit` goes from 1280m to 1536m to
  keep the 300 MB of headroom its comment asks for.
- **Pull model**, like alerts. The service polls every 30 s with `X-Alerts-Token` (service-only routes,
  same guard as the alert write routes):
  - `GET /api/screener/scripts/work` → `null` or `{columnId, ownerId, key, scriptId, revision, source,
manifest, inputs, output, symbols: string[], asOf}`; oldest due column first.
  - `GET /api/screener/scripts/bars?symbols=A,B` (up to 25) → `{series: {[symbol]: {time, open, high, low,
close, volume}}}`: the last 450 **completed** daily bars up to `asOf`, from the database only; no
    provider call.
  - `POST /api/screener/scripts/results` `{columnId, key, values: [{symbol, value, prev}], failed, done,
error}` in batches; 409 when `key` is no longer current, and the worker drops the column.
- **Due** = `key` differs from the last finished one. `key` = hash of script revision, output, inputs and the
  target date of the last finished snapshot run. So columns run after the nightly snapshot and also right after
  a column or its script is saved. A failed key is retried after 1 h, at most 3 times.
- **Limits**: 5 columns per user; 2 s per symbol; 120 s per column; 5 timeouts end the run. A symbol that
  throws, or gives a non-finite last value, is null and counted in `failed`. Values of the previous key stay
  visible (marked stale) until the new run is done; a run writes to a staging key and swaps at the end.
- **Refused**: `repaints: true` scripts, scripts without a manifest, non-plot outputs, stale manifests.
- **Tables** (owner-scoped; migration after `d4a8f1c62b07`): `screener_script_columns` (`owner_id, id, script_id,
output, inputs, name, done_key, status, error, failed, computed_at, created_at`) and `screener_script_values`
  (`owner_id, column_id, key, symbol` PK, `value, prev`). Deleting a script leaves its columns in status
  `error` "script was deleted"; deleting a column deletes its values.
- **User API**: `GET /api/screener/scripts` (list with `status: waiting|running|ready|stale|error`, `computedAt`,
  `failed`, `covered`, `error`), `POST`, `PUT /{id}`, `DELETE /{id}`.
- **Scan**: field id `script:<columnId>`; operators `> < >= <=`, `between`, `crossesAbove/Below` against a number
  or another number field that has a previous value. Request-scoped field lookup next to the static `FIELDS`
  registry; one owner-filtered outer join per column used. The owner's newest `computed_at` joins the scan
  cache key. `GET /fields` lists the caller's columns in category `script`. Not in v1: formulas and saved-screen
  alerts using script fields (refused with a clear message).
- **Web**: "Script columns" manager from the field picker (script, output, inputs, name), status with the
  error text, fields in the picker, rule builder and results table. "Waiting for the alerts service" when its
  heartbeat is missing.
- **Safety**: results are untrusted: symbols must belong to the work item, values must be finite or null, sizes
  are capped. A user's column can only name that user's scripts; every value read is owner-filtered.
- Tests: end-to-end worker against a fake API (values equal the built-in SMA/RSI), infinite loop, OOM, throw on one
  symbol, script edited mid-run (409), alerts on the same script unaffected; API ownership between two users,
  key and due rules, swap, scan filter / sort / cross / nulls last, cache key, backup fixture; web manager and picker.

Shipped: migration e5b9a2d7c318, `services/screener/scripts.py`, `routes/screener_scripts.py`,
`services/alerts/src/screener/worker.ts`, web `screener/rules/ScriptColumnsDialog.tsx` and
`screener/server/scriptColumns.ts`. Checked with the real API, worker, SQLite and Postgres: values equal a
hand-computed SMA; 250 symbols in about 0.8 s. Changed from the design:

- `key` uses the last finished snapshot run (id and provider, with at least one symbol done), not its date; a
  bar cache wipe drops all values, and nothing runs until a new snapshot run.
- `/bars` gives `timezone` and `session` per symbol. A run that never finishes counts as an attempt (3 at most).
- Script fields have the dimension `script`, which compares with any number field in both directions.
- Check runs once per column, and the first and last symbol are recomputed, so state kept outside `ta` is refused.
- The all-in-one images need 1792 MB (release note: existing CasaOS / Unraid installs must raise it).

Known: futures have no session until the symbol was opened once; column definitions are not in the user data
export; after a cache clear columns wait for the next snapshot run.

### D7d Phone layout — `done` 2026-12-22

Found (2026-12-22): most of it exists already (tab bar, bottom sheets, full-screen dialogs, one chart pane,
pinch, long-press menus below 768 px), without any test at phone width. So this item is a touch audit
(360x740, 390x844, 844x390, 600x900) and its fixes, not a new layout.

**A. Shell**

- **Phone query** covers landscape phones: `(max-width: 768px), (max-height: 500px) and (pointer: coarse)`, the
  same text in `MOBILE_QUERY` and in every CSS copy; a unit test compares them.
- **Back button**: one history entry per open layer (screen, sheet, dialog, popover sheet); Back closes the top
  one, and leaves the app only when nothing is open. Closing by other means removes its entry. The URL never
  changes. Phone query only; off in the desktop app.
- **Sheets**: swipe down on the handle or header closes (scroll areas keep their scroll); a menu opened by a
  long press ignores the finger that opened it until a fresh press.
- **Tab bar**: the first tabs that fit plus "More" (a sheet with all sections), no hidden scrolling. Watchlist,
  Alerts, Portfolio and Ask AI come first.
- Picking a symbol in a sheet closes the sheet.

**B. Surfaces**

- Screener: toolbar and header reachable (one scrolling row with an edge fade, header actions in "…"), one
  scroller for header and body with a sticky symbol column, a tap opens the detail sheet, symbols never cut.
- Overview header on its own rows; watchlists page button and footers do not wrap or clip.
- Portfolio: a visible "…" per position. Column reorder through menu entries, since touch has no drag (list
  tabs are sorted by name, so they need none).
- Inputs at 16 px (iOS zoom), targets of at least 40 px (hit area, not looks), text of at least 11 px.

**Tests**: a permanent `e2e/phone.spec.ts` (390x844, 844x390) for the blockers: screener controls, Back order,
landscape shell, tab bar, sheet swipe, no page overflow on any surface. Unit tests for the history logic.
Not covered by emulation, to try on a real phone: iOS long press and the on-screen keyboard.

Shipped: `ui/{backStack,useBackLayer,swipe,useSwipeDown,useCloseOnPick}.ts`, `navigator/phoneTabs.ts`, phone
styles of every surface above, `e2e/phone.spec.ts`, `e2e/phone-surfaces.spec.ts`. The screener and watchlists
tables sync the header from the body and always reserve the scrollbar width (desktop too). Fixed on the way:
the digest tab lost text typed while a save was running; the `.rb` class clash that boxed the symbol badges.

Known: numeric filter, portfolio picker and AI history popovers are not sheets on phones. To try on a real
phone: iOS long press, the on-screen keyboard, and Back twice on an unsaved script (Chrome may skip history
entries made without a tap).
