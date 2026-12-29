# Calendar

The Calendar section of the navigator is a month calendar with every kind of event together:
US **economic releases**, **earnings** and **ex-dividend** dates, for your watchlists, all stocks
or ETFs.

- **Month**: Monday-first, with arrows to the months that fall within the 90 days both endpoints
  allow, and **Today** when you have moved away. A day has one dot when something happens on it: red
  for a high-importance release. The current month starts at this week, and late in the month it runs
  on into the next one. Days without data (before yesterday, past the 90 days) are dimmed.
- **Keyboard**: the grid is one tab stop. Arrow keys move by day and week, Home and End to the ends
  of the week, Page Up and Page Down by month; Enter or Space chooses the day.
- **Agenda**: the chosen day (today at first), then the next days that have events, seven days in
  all. Releases show their time and name; high importance is red. Companies show Earnings or
  Dividend with its yield, your symbols (held in the selected portfolio or on a watchlist) first,
  then the largest; a day with more than five offers **Show all**.
- **Wide**: when the panel fills the window the month is large, each day names up to three events,
  and the agenda sits beside it.
- **Honest blanks**: the company endpoint returns at most 500 dates, so the agenda says up to which
  day they are listed, and a later day says they are not listed yet. A failed source keeps its
  error and Retry; the other one still shows.
- **Filter** (panel header; on phones in the month row): what to show (at least one stays on), which
  companies (**My watchlists**, **All stocks** or **ETFs**) and **Only high importance**. Holdings on
  no watchlist are not part of My watchlists.
- **About these dates**, below the agenda, names the sources and time zone.
- A company opens on the chart; the building icon on its row opens its Fundamentals.

## Where the dates come from

The dates are read from the screener's stored fundamentals, which the nightly fundamentals run
refreshes from the market data provider (Yahoo: `earningsTimestamp*` and `exDividendDate` of the
quote endpoint). Opening the Calendar never calls the provider.

- Earnings dates can be the company's estimate until it confirms the date.
- A provider without the screener fundamentals capability (see [providers](providers.md)) has no
  calendar data; the section stays empty.
- IPO calendars are not available: no supported provider offers them reliably. US economic
  releases have their own calendar, below.
- Per-symbol earnings and dividend markers on the chart (Settings → Events) are separate and come
  from the `events` endpoint.

## API

`GET /api/calendar?scope=watchlists|stocks|etfs|crypto|commodities&kinds=earnings,dividend&days=30&limit=200`

Returns `{scope, start, end, items: [{symbol, name, kind, t, mcap, yieldPct?}]}`, soonest first
(ties: larger market cap first). `t` is unix seconds UTC; the window starts yesterday so a report
from this morning is still listed. `watchlists` means all watchlists of the signed-in user.

## Economic calendar

US release dates from official, keyless sources: date, time, reference period and impact. There is
no forecast (no official source publishes one) and no actual or previous value.

| Source id | From                                                            | Releases                                                                                                                                  |
| --------- | --------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| `bea`     | `www.bea.gov` release schedule (iCalendar)                      | GDP, personal income and outlays (PCE), international trade                                                                               |
| `census`  | `www.census.gov` economic indicators calendar                   | retail sales, durable goods, housing starts, new home sales, construction spending, factory orders, business inventories, wholesale trade |
| `fed`     | `www.federalreserve.gov` FOMC calendar page and `calendar.json` | rate decisions (last meeting day, 14:00 ET); FOMC minutes, Beige Book, industrial production                                              |
| `bls`     | table checked into the app (`services/macro/bls_schedule.py`)   | Employment Situation, CPI, PPI, JOLTS, Employment Cost Index, import and export prices, productivity                                      |
| `claims`  | publication rule                                                | weekly jobless claims: Thursday 08:30 ET, Wednesday when Thursday is a federal holiday                                                    |

Impact: **high** is the FOMC decision, Employment Situation, CPI, GDP, personal income and retail
sales; **medium** PPI, JOLTS, ECI, FOMC minutes, durable goods, housing starts, new home sales,
jobless claims, industrial production and trade; **low** the rest. Other releases are not listed.

### Refresh

With `MACRO_CALENDAR` on (the default) the server fetches the sources about a minute after start
and then daily, or after 6 hours when a source failed. Requests go over https to the three hosts
above only, follow no redirects and send `TickerGlass/<version>` as User-Agent. `false` makes no
requests and the endpoint answers `enabled: false`; the digest section is left out. The time of the
next request is stored per document, so restarting the app does not fetch them again, and a longer
`Retry-After` of a source that answers 429 or 403 is respected (up to 7 days).

Each document is stored on its own, replacing its events from today on; past events are kept for 90
days. A document that cannot be fetched or read, or suddenly lists no upcoming event or under half
of the stored ones, keeps its old events and its source is reported with `ok: false`.

A release type that disappears from a document (a renamed title) while two or more of its stored
dates are over 7 days ahead keeps its stored events; the other releases are stored (`updatedAt`
moves) and the source is `ok: false`, with the type named in the log. This ends by itself when fewer
than two of those dates are left. A release with several periods on one date lists them all.

### Limits

- BLS refuses scripts (HTTP 403), so its dates are a table updated once a year with the app. It
  currently covers releases up to 2027-12-31 (`coveredUntil`). A date BLS moves during the year
  (a government shutdown, for instance) is only corrected by an app update.
- The jobless claims dates follow the rule; an unscheduled closure of the federal government is
  not known.
- `calendar.json` lists only the coming months of minutes and Beige Book releases.
- The digest lists today's releases (pre-open), or those after today up to and including the next
  trading day (close), by New York date.
- From 45 days before the BLS table ends the server logs a warning on every refresh; a digest for a
  date past it says that BLS dates are not available yet (only next to other events).

### API

`GET /api/calendar/macro?days=1..90&impact=low|medium|high` (default `30`, `low`; `impact` is the
minimum level). Reads the database only.

Returns `{enabled, start, end, items: [{slug, title, period, impact, t, source}], sources: [{id,
ok, updatedAt, coveredUntil}]}`, soonest first. `t`, `start` and `end` (exclusive) are unix seconds
UTC; the window runs from yesterday to `days` ahead, on New York dates. `period` and `updatedAt`
(last successful refresh, unix seconds) may be null. `coveredUntil` (`YYYY-MM-DD`, inclusive) is
set for `bls` only. `ok` is false for a fetched source whose last attempt failed or that never
succeeded; `bls` and `claims` are always ok. With `enabled: false`, `items` and `sources` are empty.
