# Design: bring your own bars (roadmap v3 C1, v2 3.2)

Import OHLCV bars from CSV for symbols no provider covers, and use them like any other symbol:
chart, indicators, compare, strategy tester, replay, watchlists, alerts, portfolio.

## Decisions

- **Namespace.** Imported symbols are `LOCAL:<NAME>`, `NAME` matching
  `[A-Z0-9]+([._-][A-Z0-9]+)*`, total length at most 32. The prefix never reaches an upstream
  provider: no bars, quote, metadata, news, events, fundamentals, options or live request.
- **Instance-wide, admin writes.** Bars are market data, like the bar cache and shared screener
  lists: every signed-in user (and the alerts service) reads them, only admins import and delete.
  In open mode the single user is the admin. Per-user datasets would need an owner threaded
  through every bar consumer, including background jobs.
- **Own tables** (`local_symbols`, `local_bars`). The `bars` cache is wiped on provider switch
  and cache clear, pruned by retention, and left out of backups by default; imported data must
  survive all four.
- **Served inside the services.** `BarService` and `SymbolService` delegate `LOCAL:` symbols to
  a `LocalStore`, so every consumer works without knowing about it.
- **Server-side parsing.** One parser, reachable from the web dialog and from scripts (`curl`).
  The dialog previews with `dryRun=true`.
- **CSV only.** Parquet would add a heavy dependency (pyarrow) for little gain.

## Storage

`local_symbols`: `symbol` (PK, full `LOCAL:...`), `name`, `type`, `currency`, `timezone` (IANA),
`created_at`, `updated_at`.

`local_bars`: `symbol`, `interval`, `ts` (composite PK, SQLite `WITHOUT ROWID`), `open`, `high`,
`low`, `close`, `adj_close`, `volume`. `symbol` references `local_symbols` (delete cascades).

Timestamps follow the app convention: unix seconds of the bar open; daily and longer bars at
local midnight of the symbol's timezone.

## Reading

- The requested interval is served as stored when present.
- Otherwise it is derived from a stored finer series: intraday from the coarsest stored intraday
  interval that divides it (buckets anchored at each day's first bar), `1d` from the coarsest
  intraday series, `5d` / `1wk` (Monday) / `1mo` / `3mo` from `1d` (stored or derived).
- Nothing suitable: an empty page, not an error.
- `prepost` is ignored. Nothing is ever refreshed.
- Quotes are computed from the last two daily bars; there is no live stream.
- `LOCAL:` responses are sent `no-cache` because a re-import changes history. Symbol search is
  always sent `no-cache`, or a browser would keep results from before the first import; the
  API's own search cache still spares the provider.
- Derived series are resampled chunk by chunk, holding back each step's oldest bucket (a day of
  intraday bars, a quarter of daily ones) until older bars are read: a request keeps a chunk
  (at most 100 000 source rows), that bucket and the page, not the series.

## API

All paths under `/api/local`.

| Method | Path                     | Who   |                                                    |
| ------ | ------------------------ | ----- | -------------------------------------------------- |
| GET    | `/symbols`               | user  | all imported symbols with their series             |
| POST   | `/symbols/{symbol}/bars` | admin | body: the CSV text (`text/csv`)                    |
| DELETE | `/symbols/{symbol}`      | admin | delete the symbol, or one series with `?interval=` |

`{symbol}` is the full `LOCAL:NAME`.

Import query parameters: `interval` (required, any API interval), `timezone` (IANA, default the
stored one, else `UTC`; applies to timestamps without an offset; see below), `mode` = `replace` (default) |
`merge`, `dryRun` (default false), `name`, `type` (`equity` | `index` | `crypto` | `forex` |
`future` | `etf`, default `equity`), `currency` (default `USD`), `dateOrder` = `auto` (default) |
`ymd` | `dmy` | `mdy`, `decimal` = `auto` (default) | `dot` | `comma`, and `timeColumn`, `clockColumn`, `openColumn`, `highColumn`,
`lowColumn`, `closeColumn`, `adjCloseColumn`, `volumeColumn` (header names; auto-detected when
absent). The response's `columns` has a `clock` key when a time-of-day column is used.

A symbol's stored bars are stamped for its time zone. While it has series the import keeps (other
intervals, or the same one with `mode=merge`), another `timezone` is refused (422 with
`"headers": []`, also for a dry run): use the stored one, or delete the symbol. Replacing its only
series may change the zone.

Response of `GET /symbols`:

```json
[
  {
    "symbol": "LOCAL:ACME",
    "name": "Acme",
    "type": "equity",
    "currency": "USD",
    "timezone": "UTC",
    "updatedAt": 1700000000,
    "series": [{ "interval": "1d", "bars": 250, "from": 1690000000, "to": 1700000000 }]
  }
]
```

Response of an import:

```json
{
  "symbol": "LOCAL:ACME",
  "interval": "1d",
  "dryRun": true,
  "headers": ["Date", "Close"],
  "columns": { "time": "Date", "close": "Close" },
  "rows": 252,
  "bars": 250,
  "duplicates": 1,
  "rejected": 1,
  "errors": [{ "line": 14, "message": "close is not a number" }],
  "from": 1690000000,
  "to": 1700000000,
  "sample": [{ "t": 1690000000, "o": 1, "h": 1, "l": 1, "c": 1, "v": 0 }]
}
```

`errors` holds the first 20, `sample` the first 5 bars. A file that cannot be mapped (no time or
close column, ambiguous date order or decimal mark) is a 422 whose body is
`{"detail": "...", "headers": [...]}` so the dialog can offer a column picker.

## Parsing rules

- Delimiter detected among `,` `;` tab.
- One decimal mark per file (`decimal=auto`), the other of `.` `,` separating thousands, in
  well-formed groups only. Evidence is a number in any value column that only one mark can read
  (`1.5`, `1,52`, `1,234.50`, `1.234.567`); `1,234`, `1.085` and integers read either way.
  Evidence for both marks refuses the file. With none, `;` files use a decimal comma
  (`1.085` is 1085), others a decimal point (`1,234` is 1234). `decimal=dot|comma` skips the
  detection; numbers that mark cannot read reject their row.
- Headers matched case-insensitively (`date` / `time` / `datetime` / `timestamp` / `ts`,
  `open` / `o`, `high` / `h`, `low` / `l`, `close` / `c` / `last` / `price` / `value`,
  `adj close` / `adj_close` / `adjclose`, `volume` / `vol` / `v`), also inside angle brackets
  (MetaTrader's `<DATE>`).
- Times: unix seconds or milliseconds, ISO 8601 (an offset wins over `timezone`),
  `YYYY-MM-DD[ HH:MM[:SS]]`, `YYYYMMDD`, and `d/m/y` forms with `.` `/` `-`. `auto` date order
  is decided by the whole file; if no value settles it, the import is refused.
- Separate date and time of day: when the time column holds dates only and a `time` or
  `timestamp` column holds times of day (`HH:MM[:SS]`, `HHMM[SS]`), the two are combined;
  `clockColumn` names the second column explicitly. A single column of full timestamps or unix
  times is used as it is.
- Intraday intervals: a date without a time of day is rejected ("time of day is missing"), not
  read as midnight. Unix times are instants and exempt.
- Intraday wall times without an offset that occur twice (clocks set back): the first row with
  such a time is the first occurrence, later rows with the same time the second. This assumes the
  file is in time order, oldest first. A wall time skipped by clocks set forward is read with the
  offset before the change.
- Daily and longer intervals: a value without an offset, one that is exactly midnight in its own
  offset (ISO with `Z` or `+hh:mm`), or unix time on a whole day (UTC midnight) names a calendar
  date, taken as written. Other instants take their date in `timezone`.
- Only `time` and `close` are required. Missing open, high and low copy the close; missing
  volume is 0; missing adjusted close copies the close.
- Rows with non-finite values, negative volume, or `high` below `low` are rejected and counted.
  High and low are widened to contain open and close. Negative prices are allowed (spreads,
  some futures).
- Duplicate timestamps: the last row wins.

## Limits

32 MiB per upload, 500 000 rows per file, 5 000 000 imported bars per instance
(`LOCAL_BARS_MAX_ROWS`). The parser reads the upload in several passes and keeps only the parsed
bars, and bars are written in batches, so memory stays a small multiple of the file size.

## Web

Settings, Data source tab: an "Imported data" block with the list (open on chart, delete) and an
import form (file, symbol, interval, timezone, preview, column, date order and decimal mark
pickers after a preview or a failed detection, import). The timezone picker is locked to the stored zone while the
symbol has series the import keeps. Import and delete controls only for admins. The expression lexer accepts `:` inside a
symbol so `LOCAL:A/LOCAL:B` works in compare formulas.
