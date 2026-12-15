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
  asset class from `/symbols/{symbol}` `type` (cash → "Cash"); country is the *listing* country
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

### D1c Dividend income — `todo`
Received dividends by month/year, and a 12-month forward income forecast from current shares and
the ex-dividend calendar data (B1). Yield on cost per holding.

### D1d Rebalancing — `todo`
Target weights per portfolio (holding or sector level) → drift view and the buy/sell list that
restores the targets, optionally "new cash only" (no sells).

### D1e Realized gains report — `todo`
Realized P&L per tax year using the ledger's lots (FIFO / average cost), short vs long term,
CSV export. Informational only, not tax advice.

---

## D2 Market breadth and rotation

### D2a Breadth series — `todo`
Computed from the nightly screener snapshot and stored daily: % above 20/50/200-day MA, new
52-week highs vs lows, advancers/decliners, A/D line, McClellan oscillator, per universe. Chartable
as `BREADTH:` symbols (like `LOCAL:`), so indicators, alerts and compare work on them.

### D2b Market overview — `todo`
Dashboard: breadth gauges, sector performance strip (1D/1W/1M/YTD), top movers and gaps,
index snapshot. Reuses the heatmap and hotlists.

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
