# Imported data (bring your own bars)

Import OHLCV bars from a CSV file for symbols no data provider covers: a private fund, a spread you
computed elsewhere, a dataset from research. An imported symbol is called `LOCAL:<NAME>` and works
like any other symbol on the chart, with indicators, compare, the strategy tester, replay,
watchlists, alerts and the portfolio.

Design note: [design/local-bars.md](design/local-bars.md).

## Import in the app

Open **Settings → Data source** and scroll to **Imported data**. Importing and deleting is for
administrators; in an instance without sign-in, that is you.

1. Choose the CSV file.
2. Enter a name. `ACME` becomes `LOCAL:ACME`. Names are letters and digits, optionally joined by
   `.`, `-` or `_`, up to 26 characters.
3. Pick the bar interval of the file (`1m` to `90m`, `1d`, `5d`, `1wk`, `1mo`, `3mo`).
4. Pick the time zone the timestamps are written in. It does not apply to timestamps that carry
   their own offset. Left at the default, a new symbol is read as UTC and an existing one keeps its
   time zone. While a symbol has series of other intervals, the picker is locked to its time zone.
5. **Preview** shows how the columns were read, how many rows become bars, the rejected rows and the
   first bars. Nothing is written yet.
6. **Import**.

After a preview the form offers a picker for each column, for the date order and for the decimal
mark; it does so too when the columns cannot be recognised, dates such as `03/04/2025` could be
read either way, or the numbers disagree about the decimal mark. Choose and preview again.

Importing an interval a symbol already has **replaces** that series. Other intervals of the symbol
are left alone. Name, type, currency and merging are set through [the API](#import-from-a-script);
a symbol imported in the app for the first time gets the type `equity` and the currency `USD`.

The list in the same place opens a symbol on the active chart or deletes it with all its series.
You can also type `LOCAL:ACME` in the symbol search, add it to a watchlist, or use it in a formula
such as `LOCAL:ACME/SPY` or `LOCAL:A - LOCAL:B` (see [compare.md](compare.md)).

## CSV format

A UTF-8 text file (UTF-16 with a byte order mark is read too): one header row, then one row per
bar, in any order.

```csv
Date,Open,High,Low,Close,Adj Close,Volume
2025-01-02,101.2,103.0,100.8,102.5,102.5,120000
2025-01-03,102.5,102.9,101.1,101.4,101.4,98000
```

Only a time column and a close column are required:

```csv
date;value
02.01.2025;1.234,50
03.01.2025;1.241,00
```

| Column         | Recognised headers (any case)                 | When missing |
| -------------- | --------------------------------------------- | ------------ |
| Time           | `date`, `time`, `datetime`, `timestamp`, `ts` | required     |
| Close          | `close`, `c`, `last`, `price`, `value`        | required     |
| Open           | `open`, `o`                                   | the close    |
| High           | `high`, `h`                                   | the close    |
| Low            | `low`, `l`                                    | the close    |
| Adjusted close | `adj close`, `adj_close`, `adjclose`          | the close    |
| Volume         | `volume`, `vol`, `v`                          | 0            |

Headers in angle brackets (`<DATE>`, as MetaTrader writes them) are recognised too. Other headers
can be assigned in the app or with the `timeColumn`, `openColumn`, ... parameters.

- **Delimiter**: `,`, `;` or tab, detected from the header row.
- **Decimal mark**: one per file, point or comma; the other one may separate thousands, in groups
  of three. It is taken from the numbers that can only be read one way, such as `1.5`, `1,52` or
  `1,234.50`. A file with such numbers of both kinds is refused until you choose. If every number
  could be read either way (`1,234` or `1.085`), a `;` file is read with a decimal comma (`1.085`
  is one thousand and eighty-five) and any other with a decimal point (`1,234` is one thousand two
  hundred and thirty-four). Check the first bars in the preview, and set the **Decimal mark**
  picker (the `decimal` parameter) if they are wrong.
- **Times**: Unix seconds or milliseconds, ISO 8601 (an offset in the value wins over the time
  zone setting), `YYYY-MM-DD`, `YYYY-MM-DD HH:MM[:SS]`, `YYYYMMDD`, and day/month/year forms with
  `.`, `/` or `-`. With the date order on auto, the whole file decides between day first and month
  first; if no value settles it, or such a date has a two-digit year, the import is refused until
  you choose. Times must lie between 1900 and 2100.
- **Intraday times** need a time of day: on intraday intervals a row with only a date is rejected
  (Unix times are always complete). Where clocks are set back and an hour repeats, the first row
  with a repeated time is taken as the first pass and the next as the second, so keep such files
  oldest first (or write offsets, or Unix times).
- **Bar time** is the open of the bar. Daily and longer bars are stored at local midnight of the
  symbol's time zone. A value without an offset, one that is exactly midnight in its own offset, or
  a Unix time on a whole day (UTC midnight) is taken as that calendar date; other instants take
  their date in the symbol's time zone.
- **Rejected rows**: a missing or unreadable time or close, non-numeric or non-finite values,
  negative volume, or a high below the low.
  The preview counts them and lists the first 20. High and low are widened where needed to
  contain open and close. Negative prices are allowed (spreads, some futures).
- **Duplicate timestamps**: the last row wins.

Parquet and spreadsheet files are not read; export them as CSV.

### Separate date and time columns

Date and time of day may come in two columns:

```csv
Date,Time,Close
2025-01-02,09:30,101.2
2025-01-02,09:35,101.4
```

They are combined when the time column holds dates only and a `time` or `timestamp` column holds
times of day (`HH:MM[:SS]` or `HHMM[SS]`). A time-of-day column under another header is named with
the `clockColumn` parameter, or with the **Time of day** column picker in the app.

## Import from a script

`POST /api/local/symbols/LOCAL:<NAME>/bars` with the CSV text as the body. The examples use the web
port (`http://localhost:8080`), which forwards `/api` to the API.

```sh
curl --fail-with-body \
  -H 'Content-Type: text/csv' \
  --data-binary @acme.csv \
  'http://localhost:8080/api/local/symbols/LOCAL:ACME/bars?interval=1d&timezone=Europe/Berlin&currency=EUR&name=Acme'
```

The `Content-Type: text/csv` header is required. Use `--data-binary`; `-d` would strip the line
breaks.

| Parameter                                                                                                             | Values                                                             | Default                  |
| --------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------ | ------------------------ |
| `interval`                                                                                                            | `1m` `2m` `5m` `15m` `30m` `60m` `90m` `1d` `5d` `1wk` `1mo` `3mo` | required                 |
| `timezone`                                                                                                            | IANA name, for timestamps without an offset                        | the stored one, else UTC |
| `mode`                                                                                                                | `replace` the series, or `merge` into it                           | `replace`                |
| `dryRun`                                                                                                              | `true`: only report what would happen                              | `false`                  |
| `name`                                                                                                                | display name                                                       |                          |
| `type`                                                                                                                | `equity` `index` `crypto` `forex` `future` `etf`                   | `equity`                 |
| `currency`                                                                                                            | currency code                                                      | `USD`                    |
| `dateOrder`                                                                                                           | `auto` `ymd` `dmy` `mdy`                                           | `auto`                   |
| `decimal`                                                                                                             | `auto` `dot` `comma`: the decimal mark                             | `auto`                   |
| `timeColumn`, `clockColumn`, `openColumn`, `highColumn`, `lowColumn`, `closeColumn`, `adjCloseColumn`, `volumeColumn` | header names                                                       | detected                 |

The answer reports the columns used, the numbers of rows, bars, duplicates and rejected rows, the
first 20 errors and the first 5 bars. A file that cannot be mapped is answered with `422` and the
file's headers, one over a [limit](#limits) with `413`. A file without a single usable row is not
imported.

A symbol's time zone cannot change while it has bars the import would keep (other intervals, or
the same one with `mode=merge`): such a request is answered with `422`. Leave `timezone` out or
pass the stored one; to change it, delete the symbol and import again.

Pass `name`, `type` and `currency` again when you re-import a symbol that does not use the defaults.

List and delete:

```sh
curl http://localhost:8080/api/local/symbols
curl -X DELETE 'http://localhost:8080/api/local/symbols/LOCAL:ACME?interval=1d'  # one series
curl -X DELETE http://localhost:8080/api/local/symbols/LOCAL:ACME               # the symbol
```

### Signing in from a script

- **No sign-in configured** (the default): no credentials are needed.
- **`AUTH_PASSWORD`**: sign in once, keep the session cookie, and send it with each request. Without
  a `username` this is the administrator of `AUTH_PASSWORD`; a local account with the admin role
  works too (`{"username": "...", "password": "..."}`).

  ```sh
  curl --fail-with-body -c cookies.txt \
    -H 'Content-Type: application/json' \
    -d '{"password": "your-password"}' \
    http://localhost:8080/api/auth/login

  curl --fail-with-body -b cookies.txt \
    -H 'Content-Type: text/csv' --data-binary @acme.csv \
    'http://localhost:8080/api/local/symbols/LOCAL:ACME/bars?interval=1d'
  ```

  The cookie file is a credential: keep it private and delete it when done. If `PUBLIC_URL` is an
  `https` address, the cookie is only sent over HTTPS, so use that address. Repeated wrong passwords
  lock sign-in for a minute.

- **Single sign-on or proxy headers only**: there is no password to script with. Send the request the
  way your auth proxy accepts it from scripts, or use the app. API tokens for [MCP](mcp.md) and the
  alerts service token cannot import.

## Limits

| Limit                      | Value                             |
| -------------------------- | --------------------------------- |
| Size of one upload         | 32 MiB                            |
| Rows in one file           | 500 000                           |
| Imported bars per instance | 5 000 000 (`LOCAL_BARS_MAX_ROWS`) |

Split a larger history into several files and import them with `mode=merge`. The bundled web server
accepts 32 MiB on the import address; a reverse proxy of your own must allow it too (nginx:
`client_max_body_size 32m`, ingress-nginx: the `nginx.ingress.kubernetes.io/proxy-body-size`
annotation).

## How imported symbols behave

- **Shared by the instance.** Every signed-in user and the alerts service can read them; only
  administrators import and delete.
- **Kept apart from cached market data.** Switching the provider, clearing the cache and the
  retention of cached bars do not touch them.
- **Never sent to a provider.** No bars, quotes, news, events, fundamentals or options are requested
  for a `LOCAL:` symbol, and panels that need them have nothing to show for it. The screener does
  not track imported symbols.
- **Intervals.** The stored interval is served as it is. Coarser ones are derived from it: intraday
  intervals from a stored intraday interval that divides them, `1d` from intraday data, and `5d`,
  `1wk`, `1mo` and `3mo` from daily bars. Finer intervals than what you imported are empty.
- **No live data.** The quote is computed from the last two daily bars (stored or derived from
  intraday bars; weekly or monthly data alone gives no quote). Nothing is refreshed on its own; import again to add bars. The extended-hours setting has no effect.
- **After an import or delete** the charts in your tab reload. Other tabs and users see the change
  when they load the data again (reload the page).
- **Deleting** a symbol leaves watchlists, alerts, drawings and portfolio entries that name it; they
  find no data until it is imported again.

More in [Known limitations](LIMITATIONS.md#imported-data).
