# Fundamentals

The Fundamentals section of the navigator shows the active chart symbol's company data on one page. Expand
it to fill the window, or keep it docked beside the chart. One Annual / Quarterly switch drives the page.

- **Where the money goes**: a flow from revenue through gross and operating profit to net income, with the
  cost taken at each step. Pick a period with the small revenue and net income bars under it. A loss, a
  missing figure or one that does not fit the flow (gross profit above revenue) is shown as a plain number;
  net income above operating income shows the difference as other income.
- **Statements**: income, cash flow and balance sheet in one table, the last 5 periods (3 when docked) with
  the change on a year earlier. Click a line for its bars and each period's year-on-year change. Revenue, net
  income, diluted EPS, operating and free cash flow, debt and cash can be plotted on the chart from there.
  "All rows" lists every row the provider returned. Amounts are in the instrument's currency.
- **Price against its own past**: P/E, P/S, P/B, EV/EBITDA and free-cash-flow yield today on the range of
  the shown periods, with the median marked and, from three periods on, "dearer" or "cheaper" than usual.
  Open a multiple for its value at each period end, priced at the close on that date. Quarterly multiples use
  the trailing twelve months. EV/EBITDA appears only when the provider returns an EBITDA row.
  When the provider leaves out diluted EPS and share counts, the balance sheet's shares are used.
- **Against peers**: P/E, forward P/E, dividend yield and 1-year return, the peers as dots on the same scale;
  a far outlier caps the scale ("or more"). "All peer figures" opens the table with market cap and 1-day
  change. Peers are stocks of the same industry (the whole sector when fewer than three share the industry)
  from the screener, nearest market cap first. Click one to open it on the chart.

## How deep the history goes

Depth is the provider's, not ours. Yahoo typically returns about four annual and four to five quarterly periods, so the
Statements footer says how many periods came back (for example "Yahoo returned 4 annual / 5 quarterly periods").
TickerGlass shows what the provider has and does not extrapolate.

A symbol with no company behind it (futures, crypto, currencies, indices, funds and economic series) says so,
and the Annual / Quarterly switch is hidden. Peers appear below only if the symbol has any.

Providers without statements (Twelve Data, Massive, Tiingo, Stooq, Alpaca, crypto) show "provider does not
offer fundamentals" in place of the flow, statements and valuation. Peers work with any provider that fills the
screener fundamentals ([screener](screener.md)).

## Peers API

`GET /api/peers/{symbol}?limit=10` returns
`{symbol, sector, industry, basis, rows: [{symbol, name, mcap, pe, fwdPe, divYield, perf1y, chg1d, self}]}`.
`basis` is `industry`, `sector` or `null`; the symbol itself comes first with `self: true`. The answer is
read from the database only. A symbol the screener does not track, or has no sector for yet (sector and
industry come from the weekly info pass), gets an empty list.
