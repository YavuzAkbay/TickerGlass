# Fundamentals

The Fundamentals section of the navigator shows the active chart symbol's company data in three tabs.

- **Statements**: income statement, balance sheet and cash flow, annual or quarterly. The table shows the
  key line items of the last 4 to 5 periods with year-over-year change; "All rows" lists every row the
  provider returned. Amounts are in the instrument's currency (named above the table).
- **Valuation**: P/E, P/S, P/B, EV/EBITDA and free-cash-flow yield for each fiscal period, priced at the
  close on the period's end date, with min, median and max over the shown periods next to the current value.
  Quarterly multiples use the trailing twelve months. EV/EBITDA appears only when the provider returns an
  EBITDA row.
- **Peers**: stocks of the same industry (the whole sector when fewer than three share the industry) from the
  screener, nearest market cap first, with market cap, P/E, forward P/E, dividend yield, 1-day and 1-year
  change. Click a row to open it on the chart.

## How deep the history goes

Depth is the provider's, not ours. Yahoo typically returns about four annual and four to five quarterly periods, so the
Statements footer says how many periods came back (for example "Yahoo returned 4 annual / 5 quarterly periods").
TradingView's paid plans go back 20 years; TickerGlass shows what the provider has and does not extrapolate.

Providers without statements (Twelve Data, Massive, Tiingo, Stooq, Alpaca, crypto) show "provider does not
offer fundamentals" in the Statements and Valuation tabs. Peers work with any provider that fills the
screener fundamentals ([screener](screener.md)).

## Peers API

`GET /api/peers/{symbol}?limit=10` returns
`{symbol, sector, industry, basis, rows: [{symbol, name, mcap, pe, fwdPe, divYield, perf1y, chg1d, self}]}`.
`basis` is `industry`, `sector` or `null`; the symbol itself comes first with `self: true`. The answer is
read from the database only. A symbol the screener does not track, or has no sector for yet (sector and
industry come from the weekly info pass), gets an empty list.
