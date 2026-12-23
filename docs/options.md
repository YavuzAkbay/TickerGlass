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

### Expected-move term structure

`GET /api/options/{symbol}/term?horizonDays=30&maxPoints=12` returns the expected move of every expiry within
`horizonDays` (1 to 400, default 30; the nearest expiry is always included, even beyond the horizon) for the
"Options Expected Move" cone. `maxPoints` (3 to 24, default 12) caps the expiries: past it the four nearest and the
last are kept and the rest are spread evenly over the days between them.

```json
{
  "symbol": "AAPL",
  "spot": 101.0,
  "asOf": 1796158800,
  "horizonDays": 30,
  "partial": false,
  "expiries": [
    {
      "expiry": "2026-12-08",
      "t": 1796763600,
      "daysToExpiry": 7.0,
      "atmIv": 0.32,
      "expectedMove": 2.1,
      "expectedMovePct": 2.08,
      "upper": 103.1,
      "lower": 98.9
    }
  ],
  "failed": [{ "expiry": "2026-12-15", "reason": "rate limited" }],
  "skipped": ["2026-12-22"]
}
```

`t` is the expiry instant (21:00 UTC) in unix seconds and `asOf` the time of the computation; each point uses the
same math as the chain `summary`. `skipped` lists expiries whose chain had no usable ATM IV; `failed` those that
could not be fetched, with `partial: true` (the response then carries `max-age=0` instead of 60 s, so a retry is
not served from the browser cache). A refusal by the upstream budget stops further requests and puts the rest in
`failed`, as does an open outage breaker (`UpstreamUnavailable`); a chain answered for another expiry than asked
(no longer listed) is dropped into `failed` with that reason. When no chain at all can be had the first error is
returned (429 with `Retry-After`, 404, 501 as for the chain), 404 when the symbol lists no future expiry, 503 when
the 10 s deadline ran out first. Fetching is capped at 3 concurrent requests per call (on one bounded pool of 6
threads shared by all calls) and about 10 s; nothing new is requested after the deadline.

The aggregate is not cached; every expiry is read through the per-expiry chain cache (`OPTIONS_TTL_S`), so a
repeated call or a later `/api/options/{symbol}?expiry=` for one of them costs nothing. A cold call costs about
two guard units per expiry (up to 2 x 12 = 24 plus the first call), at the caller's priority, so a `visible`
request can be refused near the end of the burst and answer `partial`. Follow-up idea: let the provider take
the already known expiry list (`known_expiries`) so a chain fetch skips the listing request and costs half.

## Strategy builder

The Options panel has a third tab, **Strategy**, a multi-leg builder with a payoff diagram. It runs in the web
app only (no backend change) on top of the chain endpoint.

- **Adding legs.** In the Chain tab click a bid (sells one contract at the bid) or an ask (buys one at the ask);
  the cell is a button, so Tab, Enter and Space work. A toast offers "Open builder". Or pick a **template**
  (long call, spreads, straddle, strangle, iron condor, butterflies, calendar and more; the strike spacing is
  the "width" in strikes), or add a stock leg. A template replaces the current legs and says so when the chain
  has too few strikes. Each leg can change side, quantity, expiry (its chain is fetched for the strike list),
  strike and price; "mid" resets the price to the current mid. A contract without a quote gets price 0 and a
  "no quote" mark.
- **The numbers.** Net debit/credit, max profit and max loss ("Unlimited" when a side has no bound),
  breakevens and the net delta, gamma, theta per day and vega are computed from Black-Scholes with each leg's
  implied volatility, the rate (default 4%, no dividends) and the contract size (default 100). Max profit, max
  loss and breakevens are evaluated at the first expiry; with several expiries they are numeric and marked
  "approx.". **Probability of profit** is approximate: a lognormal distribution with the at-the-money IV of the
  first expiry, drift equal to the rate. The chart shows the P&L at the first expiry, today (dashed) and at a
  date picked with the slider.
- **Refresh prices** re-pulls every leg's mid and IV from fresh chains and replaces hand-edited prices.
- **Saved strategies** (up to 50, the oldest is dropped past that) live in this browser only (local storage key
  `tickerglass-options-strategies`): no server sync and no backup. Loading one for another symbol opens that
  symbol on the chart.
