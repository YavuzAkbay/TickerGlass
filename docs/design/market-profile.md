# Design: TPO / market profile (roadmap v3 C3, v2 4.3)

A time-price-opportunity profile per session: how long price stayed at each level, next to the
existing volume profiles which show how much traded there.

## Decisions

- **TPO only, footprint deferred.** A footprint needs bid and ask volume per price from ticks or
  1-second bars. No provider offers either (finest interval 1m, live messages carry a price
  without trades), and the roadmap rule is to ship it only where a provider does. Estimating it
  from 1m bars would invent data. **Since superseded:** footprint was built later from trade
  feeds, separately from this indicator (see [order-flow.md](order-flow.md)).
- **An indicator, not a chart type.** `tpo-session` (category volume, overlay), next to
  `vp-session`, reusing the session periods, rows, value area and profile rendering.
- **Chart bars only.** Brackets are built from the bars of the chart interval, like the volume
  profiles. A bar longer than the bracket gives no profile.

## Definition

Per session (symbol timezone and session string):

- The session is cut into brackets of `bracket` minutes (default 30) counted from its first bar.
- The price range is cut into rows (same `layout` / `rows` / `rowSize` inputs as the volume
  profiles).
- A bracket marks every row its high-low range touches, once, however many bars it has.
- A row's value is the number of brackets that marked it. POC: the row with most marks, nearest
  the middle of the range on a tie. Value area: grown from the POC until it holds `valueArea`
  percent (default 70) of all marks, with the same growth rule as the volume profile.
- Initial balance: the high-low range of the first `ibBrackets` brackets (default 2, 0 hides it).

## Drawing

Anchored at the session's first bar, growing right, one cell per mark in bracket order. When the
cells are large enough to read, each shows the bracket's letter (`A`-`Z`, then `a`-`z`, then
repeating); smaller, they are plain blocks, and bracket order is kept. POC and value area use the
volume profile colours. The initial balance is a thin bar at the left edge of the profile.

## Limits

The newest 48 sessions are drawn, as for the session volume profile. Intraday intervals no longer
than the bracket only.
