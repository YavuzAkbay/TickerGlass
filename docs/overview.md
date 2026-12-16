# Market overview

A full-window screen (rail button below the screener, `Alt+Shift+O`, command "Open market overview")
that answers "how is the market doing" on one page. Escape or the back arrow returns to the charts.

Design note: [design/roadmap-v4.md](design/roadmap-v4.md#d2b-market-overview--wip).

## Universe

One picker in the header, S&P 500, Nasdaq 100 or All stocks, drives the breadth gauges, the movers
and the heatmap. It is remembered in this browser together with the sector period
(`tickerglass-overview-prefs`).

## Sections

1. **Indexes**: S&P 500, Nasdaq Composite, Dow Jones, Russell 2000 and VIX with last, day change and a
   30-session sparkline. Live through the quote stream; a missing quote shows a dash. A tile opens
   the index on the chart.
2. **Market breadth** (from [breadth](breadth.md)): meters for the share of stocks above their 20, 50
   and 200-day average (neutral fill, tick at 50 %, the day change in points is the only tinted
   part), advancers against decliners, new 52-week highs against lows and the McClellan
   oscillator with its sparkline. Each tile states its as-of day and opens its `BREADTH:` series on
   the chart. Before the first screener snapshot run (or for a universe not counted yet) the section
   explains that and when data appears.
3. **Sector performance**: the 11 SPDR sector ETFs (XLK, XLF, XLE, XLV, XLI, XLY, XLP, XLU, XLB, XLRE,
   XLC) as bars from a centre line, best first, for 1D, 1W, 1M or YTD. The values come from the
   screener snapshot; 1D uses the live quote when there is one. A row opens the ETF on the chart.
4. **Top movers and gaps**: top gainers, top losers, gap up and gap down (10 rows each) from the
   [hotlists](screener.md) of the picked universe, with live prices. "More" opens the Hotlists
   navigator panel on that kind and universe.
5. **Heatmap**: the top 500 stocks of the universe by market cap (one screener scan), grouped by
   sector. Loaded once the section scrolls into view. Its colour metric is local to this screen: it
   starts from the sector period and follows it when you change that, and the heatmap's own colour
   picker overrides it until the period changes again. It never writes the colour preference of the
   screener and watchlist heatmaps. The size choice (market cap, volume, ...) is shared with them. Live
   quotes go to the largest tiles only, so indexes, sectors and the movers rows stay within the
   200-symbol socket limit.

Movers, sectors and the heatmap need a finished screener snapshot (server mode); without one they
say so, and the indexes still work.

## Code

`apps/web/src/overview/`: `model.ts` (pure logic, unit-tested), `prefs.ts`, `api.ts` / `hooks.ts`
(breadth and heatmap loads), one component per section, `overview.css` (`ov-*` classes).
