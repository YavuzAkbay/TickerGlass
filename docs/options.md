# Options

The Options section of the navigator shows the option chain of the active chart symbol beside a strategy
payoff. Expanded, the two sit side by side; docked beside the chart or on a phone, the payoff is below the
chain and a bar ("2 legs, you pay $90") jumps to it.

- **Expiries**: one button per expiry with the days left. An expiry also shows its expected move once its chain
  has been loaded; no chain is requested just for that.
- **Chain**: calls left, puts right of the strike column. The **View** menu picks calls, puts or both, and
  the columns: **Quotes** (bid and ask, plus open interest when expanded), **Volume and OI** or **IV and last**. In-the-money
  cells are shaded, a line marks the spot price, strikes inside the expected move are tinted and strikes used
  by the strategy carry a dot. The chain opens scrolled to the money.
- **IV smile** (a collapsible block under the chain): implied volatility against strike for calls and puts, with
  the spot price marked. Quotes with an implied volatility under 1 % are placeholders of dead quotes and are
  left out.
- **Summary** for the selected expiry: at-the-money implied volatility, the expected move and its range, the
  straddle price and the put/call ratios (by volume and by open interest).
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

The payoff side is a multi-leg builder. It runs in the web app only (no backend change) on top of the chain
endpoint.

- **Adding legs.** Click a bid (sells one contract at the bid) or an ask (buys one at the ask); the cell is a
  button, so Tab, Enter and Space work, and picking the same one again raises the quantity. A missing quote is
  a dash and cannot be clicked. Or pick from the **strategy** menu (long call, spreads, straddle, iron condor,
  strangle, butterflies, calendar and others; the strike spacing is the "Width" setting), or add
  a stock leg. A strategy replaces the current legs and says so when the chain has too few strikes. Each leg has
  quantity steppers and an editor for side, quantity, type, expiry (its chain is fetched for the strike list),
  strike, price and IV; "mid" resets the price to the current mid. A contract without a quote gets price 0 and a
  "no quote" mark.
- **The numbers.** What you pay or receive, the most you can make and lose ("Unlimited" when a side has no
  bound), breakevens and the net delta, gamma, theta per day and vega are computed from Black-Scholes with each
  leg's implied volatility, the rate (default 4%, no dividends) and the contract size (default 100). Most to
  make, most to lose and breakevens are evaluated at the first expiry; with several expiries they are numeric
  and marked "approx.". **Chance of profit** is approximate: a lognormal distribution with the at-the-money IV
  of the first expiry, drift equal to the rate. The chart shows the P&L at the first expiry, the expected-move
  band, the spot price and a dashed line for the value on the date picked with the slider (today at the start).
- **Refresh prices** re-pulls every leg's mid and IV from fresh chains and replaces hand-edited prices.
- **Saved strategies** (up to 50, the oldest is dropped past that) live in this browser only (local storage key
  `tickerglass-options-strategies`): no server sync and no backup. Loading one for another symbol opens that
  symbol on the chart.
