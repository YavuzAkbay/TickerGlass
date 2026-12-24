# Official statistics (economic series)

Status: phases 1 to 3 built 2026-12-24 (Eurostat, StatCan, ONS, ECB, BLS);
phase 4 is not built. User guide:
[../statistics.md](../statistics.md).

Charts of consumer prices, producer prices, unemployment, output and interest rates, for the countries the
user ticks. Each installation fetches them straight from the statistics agency that publishes them.

## 1. Rules

These are requirements. Each one has a test or a review gate in section 10.

1. **Direct fetch.** The user's own TickerGlass server calls the agency. The project runs no proxy, mirror or
   shared cache.
2. **No data shipped.** The repository, Docker image and desktop app hold no observation values, not even as
   test fixtures (fixtures use invented numbers). We ship only the catalogue: which series exists and where.
   The cache is created on the user's machine, by the user's own requests.
3. **Opt-in per country.** No country is ticked at first. No request is made for a country that is not ticked.
4. **Source always visible** wherever a series is charted, exported or handed to another tool.
5. **No agency logo, emblem or implied endorsement.** Plain text names only.
6. **Nothing from other charting or data products**: no data, symbols, prefixes, naming scheme, descriptions,
   screenshots or code. Work only from the agencies' own documentation and our own code.
7. **Allowlist.** Only sources whose terms we have read and recorded in section 2 can be added.

## 2. Sources

| Id         | Agency                         | Covers                                  | Terms                                                              | Key |
| ---------- | ------------------------------ | --------------------------------------- | ------------------------------------------------------------------ | --- |
| `eurostat` | Eurostat                       | EU 27, EU / euro area totals, 12 others | Commercial and other reuse with source; say when data was modified | no  |
| `bls`      | US Bureau of Labor Statistics  | United States                           | Public domain, asks to be cited                                    | no  |
| `statcan`  | Statistics Canada              | Canada                                  | Open Licence: fixed notice, reproduce accurately, no endorsement   | no  |
| `ons`      | Office for National Statistics | United Kingdom                          | Open Government Licence v3.0: attribution, link to the licence     | no  |
| `ecb`      | European Central Bank          | Euro area key rate                      | Free reuse with source; say when data was modified                 | no  |

Eurostat's 12 others: Albania, Bosnia and Herzegovina, Georgia, Iceland, Moldova, Montenegro, North Macedonia,
Norway, Serbia, Switzerland, Türkiye, Ukraine. Its commercial permission covers EU, EFTA and official candidate
countries, so its rows for the United States, Japan and Kosovo are not in the catalogue.

Not included: IMF (commercial reuse needs permission), OECD and BIS (terms not confirmed), Australia, Brazil and
Japan (open points), FRED (forbids caching). They stay out until rule 7 is met.

## 3. Symbols

`STATS:<AREA>.<SERIES>[.<CHANGE>]`, for example `STATS:TR.PRODUCER` and `STATS:US.CONSUMER.YOY`. Our own scheme:
plain words and a dot, as `BREADTH:SP500.ABOVE50` already does.

- `AREA`: ISO 3166 alpha-2, plus `EU` and `EA`. Agency codes are mapped (`EL` -> `GR`).
- `SERIES`: `CONSUMER`, `PRODUCER`, `JOBLESS`, `INDUSTRY`, `RATE`; later `GDP`.
- `CHANGE`: `YOY` or `MOM`, for index series only.
- Fits the 32-character symbol limit. New module `statsns.py`, a peer of `breadthns.py` and `localns.py`.

Search matches our names and everyday words ("Turkey producer prices", "US CPI", "unemployment Germany"). Country and
series may be written together (`eucpi`), and a series that is off is listed as such when both are named. It has no
aliases for other products' codes.

| Series     | Eurostat                                 | US (`bls`)    | Canada (`statcan`) | UK (`ons`)    |
| ---------- | ---------------------------------------- | ------------- | ------------------ | ------------- |
| `CONSUMER` | `prc_hicp_minr`, `TOTAL`, `I25`          | `CUUR0000SA0` | `v41690973`        | `d7bt` (mm23) |
| `PRODUCER` | `sts_inppd_m`, `B-E36`, `NSA`, `I21`     | `WPUFD4`      | `v1230995983`      | `gb7s` (ppi)  |
| `JOBLESS`  | `une_rt_m`, `SA`, `TOTAL`, `T`, `PC_ACT` | `LNS14000000` | `v2062815`         | `mgsx` (lms)  |
| `INDUSTRY` | `sts_inpr_m`, `B-D`, `SCA`, `I21`        | -             | -                  | -             |

`STATS:EA.RATE` is the ECB deposit facility rate, `FM/D.U2.EUR.4F.KR.DFR.LEV`. All ids above answered on
2026-12-24, except that only the metadata of the Canadian unemployment series was checked.

Definitions differ between agencies, and the title says so: Eurostat's consumer series is the harmonised index
(HICP), not the national CPI; the UK producer series is manufactured output; index base years differ. Not every
area has every series (Georgia has only `CONSUMER`, Ukraine only `PRODUCER` and `INDUSTRY`), so the catalogue
lists each pair explicitly and the app never offers a missing one.

Added 2026-12-24, all from Eurostat: `CORE`, `FOOD`, `ENERGY`, `HOUSES`, `GDP`, `GDPQTR`, `RETAIL`, `YOUTH`,
`SENTIMENT`, `CONFIDENCE`, `BUSINESS`, `YIELD`, `DEBT`, `BUDGET`, `TRADE` (dataset ids in `catalogue.py`).

- GDP is real growth in percent. Euro amounts would mix exchange rates into the figures of countries with their
  own currency.
- The three survey series are identified as the Commission's (DG ECFIN). Eurostat's permission does not cover
  other sources, so they are credited to the Commission, whose content is under CC BY 4.0.
- Trade declared by Switzerland, and partly by Austria, is outside Eurostat's permission: neither is offered.
- Left out because the agency stopped updating them: house prices of Türkiye, retail sales of Bosnia and
  Herzegovina.
- Eurostat answers some first requests with HTTP 500 and the next one normally. The client tries again twice, after
  1.5 and 4 seconds, and counts every try; downloads run one at a time.

## 4. Structure

```
browser -> /api/bars, /api/symbols, /api/quotes      (existing routes)
             -> BarService / SymbolService / MarketService
                  -> OfficialService   is_stats(symbol): read the local cache
                       -> SourceGate (one per agency) -> OfficialClient -> agency
                          only when due and the area is ticked
```

It is not a `MarketDataProvider`: picking one replaces the stock source. It sits beside whichever provider is
active, at the same branch points as `BREADTH:` and `LOCAL:`, so the active provider never sees a `STATS:` symbol.

`api/src/tickerglass_api/services/official/` (`services/stats.py` is already the cache counters):

- `catalogue.py`: areas, series, agency ids, units, titles, attribution text. No values.
- `eurostat.py`, `statcan.py`, `ons.py`, `ecb.py`, `bls.py`: build the requests and parse the answers, both pure
  (`agency.py` is their interface).
- `client.py`: https only, host allowlist, no redirects, size cap, time limit. The User-Agent is
  `TickerGlass/<version>` and nothing about the user.
- `gate.py`: request limits (section 6).
- `service.py`: ticked areas, due checks, batching, bars, quotes, symbol info, search.

Tables (one migration):

- `official_observations`: `series, t` primary key, `value`.
- `official_series`: `series` primary key, `fetched_at`, `next_check_at`, `failures`, `error`.
- `official_sources`: `source` primary key, `day`, `used`, `blocked_until`, `refusals`, last success and error.

The ticked areas are one `app_meta` row, `official_statistics`.

Bars: each observation is one bar with open = high = low = close and volume 0, dated on the first day of its period.
Native interval is monthly; `3mo` takes the last value of the quarter. Shorter intervals return the same monthly
points, never invented days in between. Charts open as a line. `STATS:EA.RATE` is the rate at the end of each
month: a point per change would hide how long a rate stood, since a chart spaces its points evenly.

`STATS:<AREA>.<SERIES>.<CHANGE>` is a change calculated from the stored series when it is read; nothing more is
downloaded or stored. `YOY` compares with the same month a year earlier, `MOM` with the month before, `QOQ` with the
quarter before; a missing period gives no point. Offered for price, output, sales and jobs levels, not for rates and
balances. Percent, except `STATS:US.PAYROLLS.MOM`: jobs added.

## 5. Cache

The cache is an ordinary local cache: created by the user's requests, deletable in the app, rebuilt on demand.

- **Lazy.** Ticking a country makes its symbols searchable and costs no request. The first open fetches.
- **Database first.** A request is answered from `official_observations`. If the series is due, the stored values are
  served at once and one background refresh runs.
- **Schedule.** Due 24 hours after the last fetch. ONS publishes its next release date, so its series
  wait for that, for at least a day and at most 7. After a failure: 1 h, then doubling to 24 h.
- **Conditional requests** where the agency supports them: ONS sends an `ETag`, ECB a `Last-Modified`. Both answer 304
  without a body when nothing changed. The mark is kept with the app version, so an update downloads the series again. Eurostat and
  BLS sent neither, so the 24-hour rule protects them.
- **Revisions.** Agencies revise history. A refresh replaces the window it fetched in one transaction. A parse that
  is empty or under half of what is stored for that window is an error and keeps the old rows.
- **Failure.** Stored values keep being served, whatever their age, and the source card shows when they were downloaded.
- **Unticking** a country deletes its cached rows. "Delete downloads" deletes all of them, and so does
  clearing the cached market data.
- Browser responses are `no-cache`, as for `BREADTH:`.
- Values are left out of JSON export and share links, and dropped wherever the market data cache is.

## 6. Request limits

One `SourceGate` per agency: an `UpstreamGuard` (token bucket, breakers, background reserve) with its own numbers,
so trouble at one agency never blocks another or the stock provider.

| Source        | Published limit                       | Our cap                |
| ------------- | ------------------------------------- | ---------------------- |
| `bls`, no key | 25 a day, 25 series and 10 years each | 20 a day, 5 a minute   |
| `ons`         | 15 per 10 s at its strictest          | 10 a minute, 200 a day |
| `eurostat`    | none confirmed                        | 10 a minute, 200 a day |
| `statcan`     | none confirmed                        | 10 a minute, 200 a day |
| `ecb`         | none confirmed                        | 10 a minute, 100 a day |

- **Counts survive restarts.** The guard counts in memory, so the day's use is also written to `official_sources`
  before each request and loaded at start. A restart loop cannot spend the BLS allowance twice.
- **Batching.** Eurostat: one request per dataset for the series that were opened before and are due. A country
  that is ticked but never opened is not fetched. The producer dataset, every
  country and full history, was 195 KB in under a second. BLS: all US series in one request. StatCan: all in one.
- **BLS without a key** gives 25 series and 10 years per request. The first open downloads all US series together, 40
  years in 4 requests; after that one request a day covers them all, so no key is needed.
- **Single flight** per dataset, within one server process.
- **Refusals.** 429 honours `Retry-After`; without one, back off from 15 minutes, doubling to 24 hours. A 403 stops
  that agency for 24 hours. We never disguise the client or retry around a block.
- **Out of budget**: serve the cache; with no cache, say when to try again.

Typical day with 10 European countries plus US, UK and Canada, everything open: 4 Eurostat, 1 BLS, 3 ONS and 1
StatCan request, plus 1 for the ECB rate.

## 7. Settings

Section **Economic data** of the **Data source** tab:

- Switch per country with a search box. Each row lists its available series. There is no "select all": countries
  are picked one by one, and nothing is fetched until a series is opened.
- A note that the server downloads a series straight from the agency when it is first opened, and keeps it.
- Per agency: requests used today, last error, licence link.
- Storage used, and "Delete downloads".

The selection belongs to the installation and is changed by an admin, like the data provider. That makes rule 3
enforceable on the server: `OfficialService` refuses an area that is not ticked. For someone running it alone this is
the same as a personal setting. Opening an unticked symbol (from an old layout or a shared link) shows "Economic data is off" with a
button to this tab, and makes no request.

API: `GET /api/statistics`, `PUT /api/statistics/areas` (admin), `DELETE /api/statistics/cache` (admin).

## 8. Source label

Small muted text in the chart's bottom-left corner, above the time axis, whenever the main symbol or a compared
one is a `STATS:` series:

> Source: Eurostat

A click opens a small card with the dataset id and link, unit, last update, licence link and this line: "TickerGlass
is not affiliated with or endorsed by this agency." The label cannot be switched off.

- Calculated series read "Calculated by TickerGlass from Eurostat data": no agency published those numbers.
- Statistics Canada, the ONS and BLS prescribe wording; the card shows it in full.
- The BLS terms bind whoever uses the API, so a note with a link is shown wherever the United States can be turned on.
- The source is also in screenshots (footer) and CSV / XLSX exports (last row). AI gets it in the chart's
  context, MCP tools in `sources`.
- On phones the label stays; the card opens as a sheet.

## 9. Elsewhere in the app

- Watchlists, compare, expressions, indicators, drawings and price alerts work through the existing bar and quote
  paths. A quote is the latest observation with its period as the time; there is no live stream.
- Screener, options, fundamentals, SEC, breadth, relative rotation and position sizing skip `STATS:` as they skip
  `BREADTH:`.

## 10. Tests and release gates

- Parsers and planners per source, on invented numbers in the documented shapes: gaps, provisional flags, revisions,
  empty and truncated answers, HTML instead of JSON.
- Rule 3: with nothing ticked, opening every catalogue symbol sends nothing (a fake `send` that fails the test).
- Rule 4: every catalogue entry has attribution, licence link and terms-checked date; label shown in chart,
  screenshot and export.
- Rule 5: the catalogue has no image fields.
- Limits: caps, restart keeps the count, 429, 403, batching, single flight, no request while fresh.
- The active stock provider never receives a `STATS:` symbol.
- No test touches the network. A manual script checks live ids before a release.
- Before an agency is released, a person opens its terms page. The BLS pages refuse scripts. Statistics Canada's request limit is unconfirmed.

## 11. Phases

1. **Core** _(built)_: namespace, catalogue, tables, gate, store, Eurostat, branch points, and the settings tab with the country
   checklist, the source label, screenshots and exports.
2. **More agencies** _(built)_: StatCan, ONS, ECB, BLS. The owner read the two BLS terms pages on 2026-12-24.
3. **Finish** _(built)_: changes over a month, quarter and year, the source for AI and MCP, conditional requests.
4. **Later**: IMF if it grants permission, then Japan with each user's own id.

The source label is in phase 1 on purpose: no build shows a series without it.
