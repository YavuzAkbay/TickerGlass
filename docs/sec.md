# SEC EDGAR data

TickerGlass reads public filings from [SEC EDGAR](https://www.sec.gov/edgar) (free, no API key).
Today that is **insider trades** (Form 4) of US-listed stocks, shown in the symbol info panel
and, optionally, as buy/sell markers on the chart, and a **filings feed** (10-K, 10-Q, 8-K, ...)
with an optional new-filing alert, and the **institutional holders** (Form 13F) of a stock,
an opt-in that downloads SEC's quarterly bulk data sets.

## Setup: the User-Agent

SEC requires automated clients to identify themselves with contact details and blocks the ones
that do not. TickerGlass never ships a default: until you set one the feature makes **no SEC
request** and the panel says so.

- In the app: Settings -> Server -> SEC EDGAR (admin only), for example
  `Example Co admin@example.com`.
- Or in the environment: `SEC_USER_AGENT="Example Co admin@example.com"`. The environment wins and
  locks the in-app field.

A valid value is printable ASCII, 8 to 200 characters and contains an `@` (the contact). It is
stored in the server's `app_meta` table and is not part of exports or backups of user data.

The API: `GET /api/sec/config` returns `{userAgent, source: "env" | "app" | "none", configured,
locked, holders, screenerInsiders}` (`holders` is described under "Institutional holders",
`screenerInsiders` under "Screener fields"); `PUT /api/sec/config` takes
`{"userAgent"?: "..." | null, "holders"?: bool, "screenerInsiders"?: bool}`: omitted keys stay as they are, `null`
clears the User-Agent. Both need an admin; the PUT answers 409 when it sends a `userAgent` while
the environment sets one (the `holders` and `screenerInsiders` switches are not locked) and 422 when the value is invalid.

## What is fetched

- `https://www.sec.gov/files/company_tickers.json`: ticker to CIK map, kept in the database and
  refreshed when older than 24 hours.
- `https://data.sec.gov/submissions/CIK##########.json`: the issuer's recent filings. One fetch
  serves both features: the Form 4 and 4/A entries (insider trades; window default 365 days, at most 730, never fewer than 90; a wider
  window than the stored one triggers a new check even within the 6 hours) and every other form except 3 / 4 / 5 (filings feed, stored
  in `sec_filings`, kept two years). An insider refresh therefore also refreshes the feed.
- The raw Form 4 XML of every filing not stored yet, at most 80 per refresh. A bigger
  backlog is fetched over the following reads; the symbol counts as up to date only once it is
  done. Trades older than about 760 days are deleted.

Only `www.sec.gov` and `data.sec.gov` are ever contacted, over https, without following
redirects. XML is accepted only as UTF-8 or ASCII (UTF-16/32 and other declared charsets are
refused) and is rejected before parsing when it has a `<!DOCTYPE` or `<!ENTITY`.

Symbols qualify when they are US tickers: no exchange suffix (`VOD.L` is unsupported), and not
crypto, FX, an index (`^GSPC`), a breadth series or imported data. `BRK.B` and `BRK-B` both map
to SEC's `BRK-B`.

## Caching and limits

- Stored in `insider_trades`, `sec_tickers` and `sec_fetch_state`, shared by all users of the
  instance. A symbol is checked again at most every 6 hours when someone opens it; only new
  filings are downloaded.
- One refresh per issuer at a time: concurrent readers wait for it.
- SEC allows 10 requests per second and address; TickerGlass keeps to 5 across the whole process.
  On HTTP 429 or 403 it stops calling SEC for 10 minutes (doubling up to 2 hours while SEC keeps
  refusing), or for `Retry-After` when that is longer (at most a day), and logs a warning with the
  status and host. The pause is stored, so restarting the app does not end it.
- When SEC cannot be reached the stored rows are shown with `stale: true`; with nothing stored
  the API answers 503. After a failure the refresh is not tried again for 5 minutes.
- Several API processes may share one database: rows another process stored first are ignored,
  not an error.
- Response bodies are capped at 5 MB (also after decompression). Request counts appear in the
  upstream metrics under the provider name `sec`.

## The insiders API

`GET /api/insiders/{symbol}?days=365` returns `status` (`ok`, `unsupported`, `not_configured`,
`unknown`), `cik`, `name`, `stale`, `updated_at`, `trades` (newest first: `accession`, `filed`,
`date`, `t` = trade date at 00:00 UTC in unix seconds, `owner`, `role`, `code`, `acquired`,
`shares`, `price`, `value`, `owned_after`, `derivative`, `url` of the filing index) and a 90-day
`summary` (`buys`, `sells`, `buy_shares`, `sell_shares`, `net_shares`, `buy_value`, `sell_value`, `net_value`,
`buyers`, `sellers`, counted by reporting-owner CIK). The summary counts open-market purchases (code `P`) and sales (`S`) of
non-derivative securities only; other codes (grants `A`, tax withholding `F`, gifts `G`, option
exercises `M`, ...) are listed but not summed. `price` and `value` are `null` when the filing
gives the price only in a footnote. The MCP tool `get_insider_trades` returns the same data.

## The filings API

`GET /api/filings/{symbol}?limit=100` (max 300) returns `status`, `cik`, `name`, `stale`,
`updated_at` as for insiders and `filings`, newest first: `accession`, `form`, `group`, `filed`,
`accepted` (SEC's acceptance time, UTC, or `null`), `report_date`, `description`, `items` (8-K
item numbers such as `["2.02", "9.01"]`), `url` (filing index page) and `doc_url` (primary
document, `null` when unknown). Groups: `periodic` (10-K, 10-Q, 20-F, 40-F, 10-KT), `current`
(8-K, 6-K), `ownership` (Schedule 13D / 13G), `proxy` (DEF 14A, DEFA14A, PRE 14A), `offering`
(S-1, S-3, F-1, F-3, 424B*) and `other` (which includes S-4, F-4 and S-8, Form 144, correspondence and every form not listed); amendments (`/A`) share their form's group. A symbol is
refreshed when older than an hour (5 minutes of back-off after a failure); stored rows are shown
with `stale: true` when SEC is down. The MCP tool `get_sec_filings` (`symbol`, `group`, `limit`)
returns the same data.

## New-filing alerts

One alert per user and symbol, kept apart from the price alerts (those are evaluated by the
alerts service, these by the API). camelCase JSON, `notify` as in price alerts:

- `GET /api/filing-alerts` -> `{alerts: [{id, symbol, groups, notify, active, createdAt,
updatedAt}]}`
- `PUT /api/filing-alerts/{symbol}` with `{groups, notify, active?}` creates or updates the alert
  and returns it. Creating needs a US-listed symbol SEC knows and a configured User-Agent (422
  otherwise), starts watching from now on (no backfill) and is limited to 50 per user. Switching
  an alert from inactive to active also restarts from now.
- `PATCH /api/filing-alerts/{symbol}` with any of `{groups, notify, active}` changes just those
  and returns the alert (404 when there is none).
- `DELETE /api/filing-alerts/{symbol}` -> 204 (404 when there is none).

Watching restarts from now (no backfill) when an alert is created, switched from inactive to
active, or given groups it did not cover before (a PUT or PATCH that only removes groups does
not). Alerts are part of the export/import bundle as `filingAlerts` (`symbol`, `groups`,
`notify`, `active`, `cik`, `createdAt`), merged by symbol; an import resolves the CIK from this
instance's ticker map, else from the bundle's `cik`, and skips (and counts as `skipped` in the
summary) non-US symbols and ones it cannot resolve. Imported or changed alerts restart from
now. The daily digest preferences travel in the bundle's `settings`.

A background job (lease `sec-filings`) runs every 10 minutes while SEC is configured: it
refreshes the submissions of the CIKs with active alerts (when older than 10 minutes; at most
500 issuers per pass, the least recently checked first, the rest follow in the next pass) and logs
one alert-log entry per new filing of the alert's groups, oldest first, at most 10 per alert and
pass. A filing is new when SEC accepted it after the moment the alert started watching, and
within one day of the alert's cursor (the newest filing announced), so late arrivals and
filings sharing a timestamp are not lost; a filing without a time counts as accepted at the end
of its filing day. Announced filings are skipped by their fire id, so the overlap fires nothing
twice. If the user's alert log is pruned (`ALERTS_LOG_MAX`) below the entries of the last day,
filings of that day could be announced again. Entries have `kind` `filing` (not part of the log API's JSON), the symbol, the
message `AAPL filed 8-K · Items 2.02, 9.01` and `values` `{form, group, accession, url, items}`;
they are delivered through the alert's channels like any other fire.

## Institutional holders (Form 13F)

Managers with more than $100 million in US equities file a 13F within 45 days after each quarter
end. SEC has no per-company API for them, so TickerGlass reads SEC's **Form 13F data sets**
(`sec.gov/data-research/sec-markets-data/form-13f-data-sets`): one ZIP per 3-month filing window
(`01sep2026-30nov2026_form13f.zip`, about 100 MB, tab-separated files `SUBMISSION`, `COVERPAGE`,
`INFOTABLE`). No third-party mapping service is involved.

**Off by default.** An admin switches it on (Settings -> Server -> SEC EDGAR, or `PUT
/api/sec/config {"holders": true}`). Expect about 200 MB of downloads per quarter (the newest and
the previous window) and up to roughly 2 GB of temporary disk while an ingest runs (the ZIPs and
a staging database in the app data directory next to the SQLite file, else the system temp
directory; removed afterwards, leftovers of a crash are swept at the next ingest). An ingest
starts only with 2 GB free and otherwise fails with "not enough disk space". The stored result is far
smaller (the top 50 holders per security).

- **Job.** A background job (lease `sec-13f`, started and stopped with the app) wakes 5 minutes
  after start, then every 6 hours (and right after the switch is turned on). It reads the data
  sets page, takes the newest `*_form13f.zip` link and ingests it when its name differs from the
  stored one. It is idle while holders are off or no User-Agent is set. The ingest runs in a
  thread (the event loop is never blocked) while a heartbeat thread renews the lease (10 minute
  TTL) for the whole ingest, also during long SQL steps; if a renewal fails the ingest aborts. A
  failure (SEC down, a damaged ZIP, a layout change, a full disk) is stored as `holders.error`,
  leaves the previous data in place and makes the scheduled pass skip that window for 24 hours
  (`failed_window`); a stop at shutdown or a lost lease does not count against the window. `POST /api/sec/holders/ingest` (admin) ingests the newest window now, in the
  background: 202 `{started}` (false while an ingest already runs), 409 when holders are off, no
  User-Agent is set or the data was downloaded less than an hour ago. An ingest cut short (the app
  was closed) is not started again within an hour either.
- **Status.** `GET /api/sec/config` has `holders: {enabled, period, prevPeriod, window,
ingestedAt, filers, securities, running, error}` (ISO dates, `running` is true while any worker
  holds the ingest lease).
- **Download.** Streamed to a temp file in 1 MB chunks (never held in memory), with the same
  User-Agent, rate limiter, host allowlist and no redirects as every other request; capped at
  400 MB. Only `www.sec.gov` is contacted. ZIPs with member names containing a path separator are
  refused and every member is read as a capped stream (2 GB unpacked), so a zip bomb cannot fill
  the disk or memory.
- **Parsing.** Columns are found by header name. Column names follow SEC's
  `form_13f_readme.pdf`; the parser **fails loudly** (the ingest errors, the old data stays) when
  a required file or column is missing, so a layout change shows up as `holders.error` rather
  than as wrong numbers. Required: `SUBMISSION` (`ACCESSION_NUMBER`, `FILING_DATE`,
  `SUBMISSIONTYPE`, `CIK`, `PERIODOFREPORT`), `COVERPAGE` (`ACCESSION_NUMBER`, `AMENDMENTTYPE`,
  `FILINGMANAGER_NAME`), `INFOTABLE` (`ACCESSION_NUMBER`, `NAMEOFISSUER`, `TITLEOFCLASS`, `CUSIP`,
  `VALUE`, `SSHPRNAMT`, `SSHPRNAMTTYPE`, `PUTCALL`). Dates may be `14-NOV-2026` or `2026-11-14`.
- **What counts.** The report period is the most common `PERIODOFREPORT` among the window's
  13F-HR filings (the previous period comes from the previous window's ZIP). Per manager and
  period, the newest 13F-HR or 13F-HR/A with amendment type RESTATEMENT is the base and later
  NEW HOLDINGS amendments add their rows; an amendment of another type, a 13F-NT notice, and a
  manager whose original is not in the window are ignored. An amendment of a blank or other
  type counts as a restatement when the manager has no original for the period. Rows with `PUTCALL` set or a unit
  other than `SH` are dropped, `VALUE` is in dollars (multiplied by 1000 for filings dated before
  2023-01-03, when SEC switched units), and positions are summed per manager and CUSIP.
- **Storage.** `f13_securities` (per period and CUSIP: issuer, class, holders, shares, value,
  the same for the previous period, and the counts of new, closed, increased and decreased
  positions), `f13_holders` (the top 50 managers by shares per CUSIP plus up to 20 largest closed
  positions), `f13_filers` (names) and the state in `app_meta` (`sec_13f_state`). Write-then-swap:
  every row carries a generation (`gen`); an ingest writes a new generation, then one
  transaction writes the state naming it and deletes the other generations. Readers see one
  complete data set at all times, also while a (re-)ingest runs, fails or is cut short (the new
  rows are removed; rows a crash left behind are swept at the next ingest). "New" counts
  managers holding it now and not before, "closed" managers that filed this quarter but no
  longer hold it. These counts are optimistic: a manager that files late (up to 45 days after
  quarter end) is missing until the next ingest, which makes holders, shares and "closed" look
  lower than they will be, and a manager that is new to 13F, or whose previous filing is not in
  the previous data set, counts all its positions as new.
- **Ticker -> CUSIP** (`sec_cusips`, resolved on the first request for a ticker, kept 30 days;
  an unresolved ticker is tried again after 30 days or after a newer ingest). 1) The newest up to
  three Schedule 13D/G filings of the issuer (from the filings feed) are read for a CUSIP with a
  valid check digit (XML elements named like `*cusip*`, else the number next to the words
  "CUSIP"); the common-stock classes 13F lists under its 6-character issuer prefix are the
  candidates (`cusip_source` `13g`). 2) Otherwise the SEC company name is matched against
  the 13F issuer names (corporate suffixes and punctuation stripped, common-stock class titles
  only, most held first): `cusip_source` `name`, shown as approximate. With several
  common-stock classes the ticker's class suffix (`BRK-B`, `BRK.A`) is matched against the class
  titles (`CL B`); when that does not leave exactly one (`GOOG` and `GOOGL` carry no suffix) the
  answer is `cusip_source` `ambiguous` (the 13G's CUSIP, else the most held class; shown as
  approximate), so one class never silently stands for both tickers. An answer that depended on
  a failed SEC request is not stored. `PUT /api/sec/cusip/{symbol}` (admin) with `{"cusip":
"037833100"}` pins one (`manual`, never overwritten, 422 for a wrong check digit or a non-US
  symbol); `{"cusip": null}` forgets it.

`GET /api/holders/{symbol}?limit=25` (sign-in; limit up to 50) returns `status` (`ok`,
`unsupported`, `not_configured`, `disabled`, `no_data` (nothing ingested yet, or the CUSIP is not
in the data), `unmapped` (no CUSIP found), `unknown` (SEC has no CIK)), `cusip`, `cusip_source` (`13g`, `name`, `ambiguous`, `manual`),
`issuer`, `period`, `prev_period`, `summary` (`holders`, `holders_prev`, `shares`,
`shares_prev`, `value`, `new`, `closed`, `increased`, `decreased`), `holders` (`cik`, `name`,
`shares`, `value` in dollars, `prev_shares`, `change`, `change_pct` (null for a new position),
`status` `new` / `added` / `reduced` / `unchanged`) and `closed` (`cik`, `name`, `prev_shares`).
The MCP tool `get_institutional_holders(symbol, limit)` returns the same.

## Screener fields (insider activity)

Opt-in (default off): an admin switches it on in Settings -> Server -> SEC EDGAR (or `PUT
/api/sec/config {"screenerInsiders": true}`); it needs the User-Agent. It adds the screener
category `insider` with four fields over the last 90 days of open-market purchases and sales
(the same summary as the insider panel, one shared function, after the 4/A dedupe):
`insiderNetValue90d` (USD, buy value minus sell value), `insiderNetShares90d` (shares bought
minus sold), `insiderBuyers90d` and `insiderSellers90d` (distinct insiders). A stock swept
without trades has 0; a stock not swept yet, a non-US symbol or an ETF / crypto symbol is empty
(null), and so is everything while the feature is off (switching it off deletes the stored values
and the fields report `available: false`).

- **Sweep.** `InsiderSweepJob` (lease `sec-insider-sweep`, hourly, first check 5 minutes after
  start and right after the switch is turned on) refreshes the Form 4 filings of every stock-class
  screener symbol that has a CIK and whose filings were last checked more than 20 hours ago,
  one symbol at a time, paced to at most 3 SEC requests per second. Expect about one request per
  stock per day, and the first fill of a few thousand stocks to take 10 to 20 minutes. One
  symbol's failure is logged and skipped; SEC pushing back (429, outage) ends the pass and the
  next tick resumes. After each pass every value is recomputed from the stored trades (the
  window slides daily even without new filings) and symbols that left the universe are removed.
- **First fill.** The first sweep fills thousands of stocks at once, so screen alerts on the
  insider fields (like those on fundamentals) can fire a burst of matches after it.
- **Storage.** `screener_insiders` (symbol, cik, net_value, net_shares, buyers, sellers, buys,
  sells, as_of, computed_at), instance-wide; the screener LEFT JOINs it as `ins`.
- **Status and run now.** `GET /api/sec/config` has `screenerInsiders: {enabled, symbols,
swept, pending, lastRunAt, running, error}` (`symbols` = stocks with a CIK, `swept` = stored
  values, `pending` = symbols due for a refresh). `POST /api/sec/insiders/sweep` (admin) sweeps
  now in the background: 202 `{started}` (false while one runs), 409 while the feature is off
  or no User-Agent is set.

## Limitations

- 13F shows long US equity positions of larger managers, up to 45 days after quarter end;
  options, bonds and short positions are not in it. Multi-class issuers can resolve to the wrong
  class when 13D/G has no CUSIP (the `name` source is approximate): pin one with the CUSIP
  override.

- The insider and filings refreshes share one failure back-off (`sec_fetch_state.last_attempt`):
  after either fails, neither retries that issuer for 5 minutes, and a success of either clears it.

- Only filings in the issuer's `recent` list (about the last 1000 filings) are seen.
- A 4/A replaces the earlier filings (the original and older amendments) that share its
  reporting owners and period of report: only the 4/A's lines are shown. Two originals for the
  same owner and period both stay. Filings without a period or owner CIK are never merged.
- A filing that cannot be parsed, is refused or has no usable line is remembered
  (`sec_skipped_filings`, pruned after about 2.3 years) and fetched only once; network errors
  and SEC outages are retried at the next refresh.
- Widening `days` after a refresh shows the older rows only after the next refresh (6 hours),
  while the 90-day summary window is always covered.
