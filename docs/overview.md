# Market

A screen over the chart (rail button, `Alt+Shift+O`, command "Open market overview") that answers
"how is the market doing" on one page. It fills the window or docks beside the chart (the header's
size button); docked and on phones everything stacks. Escape or the back arrow returns to the charts.

Design note: [design/roadmap-v4.md](design/roadmap-v4.md#d2b-market-overview--done-2026-12-16).

## Header

- **Universe** (S&P 500, Nasdaq 100, All stocks) drives breadth, movers and the heatmap.
- **Period** (1D, 1W, 1M, YTD) drives the sector bars, the heatmap colour and the "gainers and
  losers" list. Breadth and rotation do not follow it.
- **Sector chip**: shown while a sector is picked; press it to show all sectors again.

Universe and period are remembered in this browser (`tickerglass-overview-prefs`, v2: the rotation
settings live there too). The picked sector is not saved.

## Layout

**Index strip**: S&P 500, Nasdaq Composite, Dow Jones, Russell 2000 and VIX with last, day change and
a 30-session sparkline. Live through the quote stream; a missing quote shows a dash. A click opens the
index on the chart.

**Sectors** (side column): the 11 SPDR sector ETFs as bars from a centre line, best first. Values come
from the screener snapshot; 1D uses the live quote when there is one. Picking a sector narrows the
heatmap and the movers; picking it again clears it. "Open XLK on chart" (or the row's context menu)
opens the ETF.

**Heatmap**: the top 500 stocks of the universe, or of the picked sector within it, by market cap (one
screener scan). Its colour metric is local to this screen: it starts from the period and follows it,
and the heatmap's own colour picker overrides it until the period changes again. It never writes the
colour preference of the screener and watchlist heatmaps. The size choice is shared with them. Live
quotes go to the largest tiles only, within the 200-symbol socket limit.

**Movers**: by default the five biggest gainers and losers of the period, as bars. Prices are live; the bars show
the change up to the snapshot's close, which the ranking uses.
The first picker offers every [hotlist](screener.md) (25 rows each, ranked at the last close, so the
period does not apply). The second picker sets the universe: "Same as page", an index list, or All
stocks, ETFs, Crypto, Commodities. A row opens the chart; right-click or long-press adds to a
watchlist, adds an alert or copies the symbol. With a sector picked, or for 1W, 1M and YTD, the list
comes from a screener scan with the hotlist's own rules (the hotlist API has no sector or period).

**Breadth** (from [breadth](breadth.md)): advancers against decliners, the share of stocks above the
50-day average over the last 60 sessions, meters for the share above the 20, 50 and 200-day averages,
new 52-week highs against lows and the McClellan oscillator. Each figure opens its `BREADTH:` series
on the chart. Breadth is stored per universe only, so with a sector picked it says that it still
covers the whole universe.

**Relative rotation** (Relative Rotation Graph): RS-Ratio (x) against RS-Momentum (y), both centred
on 100, for the 11 sector ETFs or any of your watchlists (first 20 plain symbols; expressions,
`BREADTH:` and `LOCAL:` symbols are skipped) against a benchmark (SPY, QQQ, ^GSPC or a symbol you
type). Weekly (default) or daily, tail length 1 to 20 (default 8). The watchlist picker sits above the
graph; benchmark, timeframe and tail length are under **Options** beside it. Quadrants: Leading (top right),
Weakening, Lagging, Improving (top left), with neutral tints (relative strength is not price
direction); iris marks only the hovered or focused symbol. Each symbol is a tail of dots ending in
a larger head; hover for the values and date, click the head or its legend row to open it on the
chart, use the dot in the legend to hide or show it (remembered per source). Loaded once the block
scrolls into view, from 600 daily closes per symbol (`/api/bars`, shared with the portfolio's
cache); weekly closes are built client-side (last close of each UTC week). Symbols with fewer than
2n + tail periods of history (n = 10 weekly, 14 daily) are listed as "not enough history".
JdK's formula is proprietary, so this is an open approximation: `rs = 100 x close / benchmark`,
`RS-Ratio = 100 + z(rs, n)`, `RS-Momentum = 100 + z(one-period change of RS-Ratio, n)` with z the
rolling z-score over n periods. Values are comparable across symbols but not equal to
StockCharts' or Bloomberg's. Code: `apps/web/src/rrg/`.

With a sector picked, its ETF stands out on the graph (sector source only).

Movers, sectors and the heatmap need a finished screener snapshot (server mode); without one they
say so, and the indexes still work.

## Code

`apps/web/src/overview/`: `model.ts` (pure logic, unit-tested), `prefs.ts`, `api.ts` / `hooks.ts`
(breadth and heatmap loads), one component per section, `overview.css` (`ov-*` classes).
