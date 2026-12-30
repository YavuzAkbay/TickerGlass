# Market breadth

Breadth series say how many stocks take part in a move, not just where an index closes: the share of
stocks above their 50-day average, new 52-week highs against lows, advancers against decliners, the
advance/decline line and the McClellan oscillator. The server computes them each night from the same
daily bars as the [screener](screener.md) and stores one row of counts per universe and session day.

Each series is a symbol, `BREADTH:<UNIVERSE>.<METRIC>`, for example `BREADTH:SP500.ABOVE50`. It works
like any other symbol on the chart: indicators, compare, formulas (`BREADTH:SP500.ADV /
BREADTH:SP500.DEC`), watchlists, alerts and the strategy tester read it through the normal bars API.

Design note: [design/roadmap-v4.md](design/roadmap-v4.md#d2a-breadth-series--done-2026-12-16).

## Universes

| Universe          | Members                                                                                                                |
| ----------------- | ---------------------------------------------------------------------------------------------------------------------- |
| `SP500`, `NDX100` | The bundled S&P 500 and Nasdaq-100 lists (one universe per shared index list; an overridden list counts as overridden) |
| `STOCKS`          | Every tracked stock-class symbol (crypto, ETFs and commodities are left out)                                           |

`GET /api/breadth/universes` lists the universes that have data, with the first and latest session day,
the number of members counted on the latest day, the latest value of every metric, and the symbol of
each series. It is empty until the first screener snapshot run has finished.

## Metrics

| Metric                           | Value                                                                                                                                     |
| -------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| `ABOVE20`, `ABOVE50`, `ABOVE200` | Percent of members whose close is above their 20, 50 or 200-day simple average. Only members with that many bars count in the denominator |
| `HIGHS`, `LOWS`                  | Members closing above the highest / below the lowest close of the 252 sessions before                                                     |
| `NHNL`                           | `HIGHS - LOWS`                                                                                                                            |
| `ADV`, `DEC`                     | Members closing above / below the previous close                                                                                          |
| `NETADV`                         | `ADV - DEC`                                                                                                                               |
| `ADLINE`                         | Running sum of `NETADV` over the stored history                                                                                           |
| `MCO`                            | McClellan oscillator: EMA19 minus EMA39 of the ratio-adjusted net advances `1000 * (ADV - DEC) / (ADV + DEC)`                             |

Details that matter when reading them:

- A day counts a member only when it has a bar that day and a previous bar. A day where fewer than half
  of the universe's members have one is skipped.
- 52-week highs and lows are **close-based** and need 252 earlier bars, so they start about a year after
  a symbol's first bar. With the 450 daily bars the job reads, the series of `HIGHS`, `LOWS` and `NHNL`
  cover roughly the last 200 sessions at first and grow by a session per night.
- On a day nothing moved (`ADV + DEC = 0`) the ratio-adjusted net advances count as 0 in the
  `MCO` input.
- The EMAs of `MCO` start from the plain average of their first 19 / 39 values, so the oscillator
  begins on the 39th stored day.
- `ADLINE` and `MCO` are computed when read from the stored counts. Their level depends on where the
  stored history starts, so compare their shape, not their absolute value, across servers.

## Charting

Bars have open = high = low = close = the value and no volume, one per session day (stamped at UTC
midnight). Weekly and monthly intervals are built from them like any other series; intraday intervals
answer no bars. A series has no live feed: it updates once a night, after the snapshot run. A symbol that
names an unknown universe or metric is "not found", like an unknown `LOCAL:` symbol. Search finds the series
by universe or metric name (try `breadth`, `McClellan`), and symbol info names them readably, e.g.
"S&P 500 · % above 50-day MA". Options, fundamentals, news and events do not exist for them.

The screener does not scan breadth symbols.

## How it is computed

After a `done` or `partial` snapshot run, the job reads the cached daily bars of every member (the
run has just synced them; the provider is never called) and computes every session day those bars
cover. Per-symbol flags are computed once and summed per universe. The first run therefore backfills
about a year; later runs recompute the same window and update the rows, and rows older than the
window stay.

Members are the stock-class symbols within the screener's tracked set (`SCREENER_MAX_SYMBOLS`): list
members beyond the cap, and symbols the screener does not know, are not part of the universe and not
of the "half of the members" coverage test. A universe with no day of enough coverage is logged as a
warning.

A stored day is only updated by an equal-or-fuller recomputation, column group by column group:
the advance/decline counts when at least as many members were counted, and each of the 20, 50 and
200-day and new high/low figures when its own denominator is at least the stored one. A degraded run,
where many members have no recent bars, therefore cannot overwrite a better earlier row, and neither
can the oldest days of a run's bar window, which lack the bars the averages and highs/lows need. Days
not stored yet are still written.

A breadth failure is logged and never fails the run. Changing the data provider clears the stored
rows together with the screener snapshots; the manual cache clear (`POST /api/server/cache/clear`)
does not touch them, and they are rebuilt or refreshed by the next run.

## Limitations

- **Survivorship**: history is computed with today's membership. Stocks that left an index are absent
  from its past, and ones added recently are present before they joined. Curated lists are as accurate as
  the bundle date shown in the screener's list picker.
- Symbols that failed or have no cached bars are missing from a day's counts; `members` of a day says
  how many were counted.
- Data comes from the tracked sample (`SCREENER_MAX_SYMBOLS`, 800 by default), so `STOCKS` is a sample of
  the market, not all of it.
- Daily data only, US-session dates (each symbol's own exchange date).
