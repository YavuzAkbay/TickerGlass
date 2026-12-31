# Roadmap v3: "paywall gaps"

Goal: close the gaps left after comparing the usual paid plans of charting platforms (2026-12-01) with
TickerGlass. They limit drawings (30 on Basic), indicators, alerts, layouts, AI scans
and MCP requests per plan; TickerGlass has none of those caps, so v3 focuses on the features
they sell that we still lack. Same rules as [roadmap v2](roadmap-v2.md): one item at a
time, a short design note before code, tests with each item.

Status legend: `todo` · `design` · `wip` · `done` · `dropped`.

The pricing page lost its check-mark icons when fetched, so some rows were unreadable. Only rows
with clear numbers or bullet text were used.

---

## Where we already match or beat the paywall

Unlimited drawings (70+ tools), unlimited indicators (85+), 16 synced charts per layout,
unlimited layouts, alerts and watchlists, server-side alerts without expiry, 8 delivery channels,
screener with heatmap and saved screens, strategy tester, tick-by-tick replay with paper trading,
portfolio and journal, auto chart patterns, anchored VWAP, auto Fib, symbol compare with formulas,
18 chart types, volume profile, local or cloud AI analyst.

---

## Tier A: Quick wins and AI parity

### A0 README comparison row — `done` 2026-12-01

Add a row to the "Features that are usually paid add-ons" table: unlimited drawings, saved layouts,
watchlists and symbols. Keep the generic wording (no named product in the table).

### A1 AI screener (natural language → screen) — `done` 2026-12-01 (design: [ai-screener.md](ai-screener.md); guide: [ai.md](../ai.md#find-stocks-with-a-sentence-screens))

Paid plans meter "AI Screener scans" (100–500/day). Ask AI turns a sentence ("profitable tech
stocks with RSI under 30 and price above the 200-day average") into a screener rule set.

- Reuse the existing server-side formula parser and the screener rule model
  (`apps/web/src/screener/rules`); the model only emits formulas / rules, it never touches SQL.
- New read-only tool in the AI tool set (`screener_build`) that returns a rule set; the web side
  validates it against the same schema as the manual builder, shows it for editing, then runs it.
- Works on all AI tiers that have tool calling; a model without tools gets a "needs tool calling"
  hint. Reject unknown fields and operators; cap rule count.
- Needs: field catalogue sent to the model (compact), result summary back to the model for a
  follow-up explanation.
- Tests: schema validation, refusal of invalid output, golden prompts with the demo AI provider.

### A2 AI alert generation — `done` 2026-12-01 (design: [ai-alerts.md](ai-alerts.md); guide: [ai.md](../ai.md#alerts-from-a-sentence))

"AI alert generations" (50–500/day) on paid plans. Ask AI turns a sentence into an alert
("tell me when AAPL crosses above its 50-day average on the daily").

- Tool `alert_propose` returns a condition in the existing alert model (left / op / right,
  indicators from the registry). The user confirms in the normal alert dialog; nothing is created
  silently.
- Reuse `catalog.ts` (`search_indicators`, `coerceInputs`) from the AI tools for indicator lookup.
- Also offer "suggested alerts" on a chart: 2–3 proposals derived from the current chart brief.
- Tests: proposal → dialog state mapping, rejected malformed proposals.

### A3 Candlestick pattern recognition — `done` 2026-12-01 (design: [candle-patterns.md](candle-patterns.md); guide: [indicators.md §9](../indicators.md))

No code exists for it today (`chart-patterns` covers chart formations, not candle patterns).

- New indicator `candle-patterns` in `packages/indicators` with toggles per pattern: doji,
  hammer / hanging man, shooting star / inverted hammer, engulfing, harami, piercing / dark cloud,
  morning / evening star, three white soldiers / three black crows, marubozu, tweezers.
- Trend context from a configurable lookback (a hammer needs a prior downtrend), body / shadow
  ratios as inputs, labels as shapes. Shape outputs are strategy-tester signals; alerts only read
  plot outputs, so a companion `candle-signal` indicator (own pane, bullish / bearish counts)
  carries the alert side.
- Pure functions, unit tests per pattern with hand-built bars.

### A4 MCP server — `done` 2026-12-01 (read-only v1, architecture A; indicator tools via a Node sidecar remain a later option) (design: [mcp-server.md](mcp-server.md); guide: [mcp.md](../mcp.md))

Paid plans include 10–500 MCP requests a day. A self-hosted MCP server has no cap.

Shipped: the API endpoint `/api/mcp` (Python MCP SDK in the FastAPI app, stateless, read-only tools,
per-user bearer tokens, `MCP_ENABLED` / `MCP_RATE_PER_MIN` / `MCP_ALLOWED_ORIGINS`) and the token
routes `/api/me/mcp-tokens`. Still to do: the Settings → MCP section in the web app (create, copy
once, list, revoke); until then tokens are created through the API (see the guide). The text below
is the original brief; the design note records what was decided.

- Separate service or an API route speaking MCP over streamable HTTP, bearer token from the
  existing auth (multi-user aware: a token is scoped to one user).
- Read tools first: quote, bars, indicators computed by the indicator package, screener scan,
  watchlists, alerts list, fundamentals. Write tools (create alert, add to watchlist) behind an
  explicit "allow writes" setting, off by default.
- Rate limit per token, redacted logs, docs with config snippets for common MCP clients.
- Needs a design note first (where indicator math runs: server needs a Node runtime, or tools
  limited to API-side data).

---

## Tier B: Analysis depth (carried over from roadmap v2 Tier 4)

### B1 Market-wide calendars — `done` (v2 4.2)

Earnings across watchlists and the screener universe, economic calendar with impact level, IPO and
dividend calendars. Navigator section plus chart events. Provider support decides what is
possible; start with earnings and dividends from the Yahoo provider.

Shipped: earnings and ex-dividend calendar over watchlists or a screener class (`GET /api/calendar`,
navigator Calendar section, [docs/calendar.md](../calendar.md)). Not done: economic and IPO
calendars (no provider offers them), chart-event markers for the market-wide dates.

### B2 Multi-timeframe screener filters and scripts in the screener — B2a `done`, B2b `todo` (v2 4.5)

`rsi(14, '1W') < 30 and close > sma(200)` computed in the nightly snapshot for weekly and monthly
columns. Second step, a script screener: run a user script over the
universe and filter on its output (isolated runtime from alerts-on-scripts, with time and memory
limits, results cached in the snapshot).

**B2a shipped:** weekly and monthly snapshot columns (`rsi14W`, `sma50W`, `pctVsSma20W`, `rsi14M`,
`sma12M`, ...) resampled from the stored daily bars, usable in rules, formulas and columns
([screener.md](../screener.md)). Fixed field names instead of `rsi(14, '1W')` call syntax, so no
parser change; lengths are bounded by the 450 stored daily bars (no 200-week average).
**B2b open:** scripts in the screener, needs its own design note first.

### B3 Fundamentals view — `done` (v2 4.1)

Income, balance and cash-flow statements (annual and quarterly), valuation history, peer table.
Depth is limited by the provider (paid plans elsewhere offer 20 years); show what the
provider returns and say so.

Shipped: navigator Fundamentals section with Statements, Valuation (per fiscal period, priced at
period end) and Peers tabs, plus `GET /api/peers/{symbol}` over the screener's sector, industry and
market cap ([fundamentals.md](../fundamentals.md)). Peers are limited to symbols the screener
tracks.

### B4 Options chain and IV — `done` (v2 4.4)

Chain by expiry, IV smile, put/call ratio, expected-move band on the chart. Yahoo provider first.
Later: a saved options strategy builder (paid plans limit these to 3–25).

Shipped: `options` provider capability (Yahoo, demo), `GET /api/options/{symbol}` with ATM IV,
expected move and put/call summary, navigator Options section (chain, IV smile) and an
expected-move band on the chart ([options.md](../options.md)). Not done: strategy builder.

Follow-up done: the **Options Expected Move** indicator (`expected-move-cone`, `OEM`), an options-implied
one-sigma cone right of the last bar with one point per listed expiry. It adds `GET /api/options/{symbol}/term`
(ATM IV per expiry), the `usesOptions` host data channel for indicators and the time-anchored `cone` output
([indicators.md](../indicators.md) §11). The flat expected-move lines above are unchanged.

---

## Tier C: Data independence and order flow (carried over)

### C1 Bring your own bars — `done` 2026-12-02 (v2 3.2) (design: [local-bars.md](local-bars.md); guide: [local-data.md](../local-data.md))

CSV / file import of bars for symbols no provider covers, stored per symbol and interval.

Shipped: CSV import into instance-wide `LOCAL:` symbols (`/api/local`, own tables, admins write),
coarser intervals derived from the stored ones, an Imported data block under Settings → Data source
with preview and column mapping, and `LOCAL:` symbols in formulas and watchlists
([local-data.md](../local-data.md)). Not done: Parquet, per-user datasets.

### C2 Local history archive — `done` 2026-12-02 (v2 3.4) (design: [history-archive.md](history-archive.md); guide: [caching.md](../caching.md#6-history-archive))

Keep fetched bars permanently so history does not depend on a provider's lookback. This is how we
beat the usual bar caps (5K on Basic, 40K on Ultimate).

Shipped: opt-in `ARCHIVE_ENABLED` / `ARCHIVE_MAX_ROWS`, a per-data-source `archive_bars` table
written through from the bar cache, older bars copied back on every backfill and served when a first
backfill fails, split and re-adjustment rescaling, copying the existing cache at startup, and admin
status and delete (`/api/server/archive`, Settings → Server). Not done: filling holes from another
provider, export of the archive.

### C3 TPO / market profile — `done` 2026-12-02; footprint `dropped` (v2 4.3 remainder) (design: [market-profile.md](market-profile.md); guide: [indicators.md](../indicators.md#10-market-profile-tpo))

Fixed-range VP drawing already exists; TPO is the next step. Footprint needs tick or 1-second
data, so it ships only for providers that offer it and is hidden otherwise. Last in the order
because of effort and data limits.

Shipped: the `tpo-session` indicator (Market Profile / TPO), a profile per session of bracket
letters with point of control, value area and initial balance, computed from the chart's intraday
bars, newest 48 sessions. Dropped: footprint, since no provider offers tick or 1-second data with
volume per price, and estimating it from 1m bars would invent data. Since superseded: footprint was
built from exchange and stock trade feeds instead of the price provider ([order-flow.md](order-flow.md)).

---

## Not planned

Broker trading and Plaid connections, contests and social features, bond screener, yield curves,
real-time exchange data (limited by free providers), publishing scripts to a community.

---

## Order

A0 → A1 → A2 → A3 → A4 → B1 → B2 → B3 → B4 → C1 → C2 → C3

Reasoning: A0 is minutes. A1 and A2 share the same tool plumbing and ship the two AI features
paid plans meter. A3 is cheap and visible. A4 needs the most design. B items extend the screener
and research panels that already exist. C items change the data layer and go last.

Leftover roadmap v2 items (2.6 Home Assistant / MQTT, 2.7 YunoHost, H1–H4 hardening) stay in
[roadmap-v2](roadmap-v2.md) and can be slotted in between whenever they unblock something.
