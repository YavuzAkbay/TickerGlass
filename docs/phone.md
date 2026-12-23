# TickerGlass on a phone

The web app has a phone layout, used on narrow screens (up to 768 px) and on phones held sideways.
There is nothing to turn on. Open your server's address in the phone's browser and, if you like,
[install it as an app](../README.md#install-as-an-app). To reach the server from a phone, first read
[Exposing it safely](self-hosting.md#exposing-it-safely).

- **Tab bar.** Watchlist, Alerts, Portfolio and Ask AI come first, then as many other sections as fit.
  **More** lists the rest.
- **Sheets.** Sections open as sheets over the chart. Swipe down on the handle or header to close one.
  Picking a symbol closes the sheet and shows its chart.
- **Back** closes the top sheet, dialog or screen, and leaves the app only when nothing is open.
- **Menus.** Long-press where you would right-click with a mouse.
- **Chart.** One chart is shown at a time, also in multi-chart layouts. Pinch to zoom.
- **Screener.** The symbol column stays in place while you scroll sideways; tap a row for its details.
- **Portfolio.** Each position has a **…** button with its actions.
- **Columns** are reordered from their menu, because dragging needs a mouse.

## Limits

- The layout is tested in emulated phone browsers. Long press on iOS and the on-screen keyboard have
  not been verified on real devices; please report problems.
- The numeric filter, the portfolio picker and the Ask AI history open as small popovers, not sheets.
