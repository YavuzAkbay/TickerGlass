# Calendar

The Calendar section of the navigator lists upcoming **earnings** and **ex-dividend** dates for your
watchlists or a whole screener class (stocks, ETFs, crypto, commodities), grouped by day.

## Where the dates come from

The dates are read from the screener's stored fundamentals, which the nightly fundamentals run
refreshes from the market data provider (Yahoo: `earningsTimestamp*` and `exDividendDate` of the
quote endpoint). Opening the Calendar never calls the provider.

- Earnings dates can be the company's estimate until it confirms the date.
- A provider without the screener fundamentals capability (see [providers](providers.md)) has no
  calendar data; the section stays empty.
- Economic and IPO calendars are not available: no supported provider offers them reliably.
- Per-symbol earnings and dividend markers on the chart (Settings → Events) are separate and come
  from the `events` endpoint.

## API

`GET /api/calendar?scope=watchlists|stocks|etfs|crypto|commodities&kinds=earnings,dividend&days=30&limit=200`

Returns `{scope, start, end, items: [{symbol, name, kind, t, mcap, yieldPct?}]}`, soonest first
(ties: larger market cap first). `t` is unix seconds UTC; the window starts yesterday so a report
from this morning is still listed. `watchlists` means all watchlists of the signed-in user.
