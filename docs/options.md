# Options

The Options section of the navigator shows the option chain of the active chart symbol.

- **Chain**: calls on the left, strikes in the middle, puts on the right, with bid, ask, last, implied
  volatility, volume and open interest. In-the-money rows are shaded and the strike nearest the spot price is
  marked.
- **IV smile**: implied volatility against strike for calls and puts, with the spot price marked. Quotes with
  an implied volatility under 1 % are placeholders of dead quotes and are left out.
- **Summary** for the selected expiry: at-the-money implied volatility, the expected move, the straddle price
  and the put/call ratios (by volume and by open interest).
- **Expected move on the chart**: a switch draws the upper and lower bound of the expected move as horizontal
  lines on the chart.

## How the numbers are made

- **ATM implied volatility** is the mean of the call and put IV at the strike nearest the spot price, ignoring
  dead quotes.
- **Expected move** = spot x ATM IV x sqrt(days to expiry / 365). Expiry is taken at 21:00 UTC (the US close);
  an expiry today uses a quarter of a day so the move is not zero. This is a one-standard-deviation move
  implied by the market, not a forecast of direction.
- **Straddle** is the ATM call plus the ATM put, each at the bid/ask midpoint (the last trade when there is no
  quote); empty when either is missing.
- **Put/call ratio** is total put volume over total call volume (and the same for open interest) of the
  selected expiry only.

## Providers

Yahoo serves options (delayed, like its quotes) and so does the demo provider (synthetic chains). Every other
provider answers "does not offer options". A symbol without listed options returns 404. The chain is cached
for two minutes (`OPTIONS_TTL_S`), and one chain costs two upstream requests: the expiry list and the chain.

## API

`GET /api/options/{symbol}?expiry=YYYY-MM-DD` returns the chain of that expiry (the nearest when absent or not
listed): `{symbol, currency, spot, expiries, expiry, calls, puts, summary}`. `iv` is a fraction (`0.25` is
25 %). Capabilities list `options` as a boolean.

Not built yet: a saved options strategy builder with payoff diagrams (TradingView limits these to 3 to 25).
