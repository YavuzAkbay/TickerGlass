# Order flow: order book, trades, delta, CVD and footprint

A price chart shows where price went. Order flow shows what happened on the way: who is waiting to
buy and sell, and which side was in a hurry. This is often called **Level 2** data.

- **Crypto** is free and needs no account or key. It comes from six exchanges and is added up.
- **Stocks** need a paid data account that you connect yourself
  ([below](#stocks-connecting-a-source)).

Order flow is separate from the [price provider](providers.md) that draws your candles. A `BTC-USD`
chart on Yahoo prices still gets its order book from the exchanges, so volume here will not match
the chart's volume.

## The ideas in one minute

- A **limit order** waits at a price. The waiting buy orders are the **bids**, the waiting sell
  orders are the **asks**. The list of both is the **order book**.
- A **trade** happens when someone takes a waiting order right away. If they took an ask, it counts
  as a **buy**. If they took a bid, it counts as a **sell**.
- **Delta** is buys minus sells in one bar. **CVD** (cumulative volume delta) is delta added up bar
  after bar.
- A waiting order is not a promise. It can be cancelled before anyone trades with it.

Delta does not say "there were more buyers than sellers": every trade has one of each. It says which
side was less patient.

## Where to find it

| What                    | Where                                                                                                                      |
| ----------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| Order book and trades   | The **Order book** section of the right toolbar, or "Order book" in the command palette                                    |
| Depth on chart          | The button at the top of the Order book section, or "Depth on chart" in the command palette                                |
| Volume Delta, CVD       | **Indicators**, under volume: _Volume Delta_ and _Cumulative Volume Delta_                                                 |
| Footprint               | **Indicators**, under volume: _Footprint_                                                                                  |
| Exchanges, stocks, disk | **Settings → Data source → Level 2** (only an administrator can change it on a server with [users](self-hosting.md#users)) |

## Order book

The section follows the symbol of the active chart. On a narrow panel you switch between **Book** and
**Trades**; a wide panel shows both side by side.

- **Best bid** and **best ask**: the highest waiting buy and the lowest waiting sell, with the
  exchange each one is on. Because the two can be on different exchanges, the best bid can be higher
  than the best ask for a moment.
- **Spread**: the smallest gap between bid and ask on any single exchange.
- **More bids / more asks**: compares the waiting size close to the price (at most 0.5% each side,
  and only as far as every exchange in the total reaches).
- **The ladder**: asks and bids by price, with the size at each price and the running total. Choose
  wider or narrower price rows with **Price grouping**. A dimmed row means not every exchange sends
  its book that far, so the number there is not the full total.
- **The exchange button** (for example "6 exchanges") lists each exchange, its state, the pair used
  and its share of the sizes near the price.

## Recent trades

Newest first: time, price, size and side (buy or sell, as above). Hover a row to see the exchange.
**Smallest trade shown** hides small trades so that large ones stand out. It is remembered per
symbol.

## Depth on chart

Draws the live order book as horizontal bars at the right edge of the price chart: the longer the
bar, the more is waiting at that price. A few unusually large orders that stay for a couple of
seconds get their size written next to them.

It is off until you switch it on, then applies to every chart and is remembered in the browser. It
shows only what is waiting **now**. There is no history of past books (no liquidity heatmap), and it
is not available in replay.

## Volume Delta

One column per bar: green when more was bought than sold, red when more was sold.

A paler column means the bar holds data from only one exchange while newer bars have several, or the
history is still loading. The **Exchanges** input chooses:

- **All exchanges** (default): the total of every exchange that has data for that bar.
- **Binance only**: less of the market, but comparable all the way back, because long history exists
  only for Binance ([History](#history-and-its-limits)).

## CVD

A line that adds up delta. Rising means buys have been winning. **Reset** restarts it every day
(default), every week or never. It does not reset on bars as long as the period itself, such as a
daily reset on a daily chart.

Bars without data leave a gap and do not change the total. A small orange diamond at the bottom
marks a bar where the set of exchanges in the data changed, or where complete data takes over from
incomplete: be careful comparing the line across it.

## Footprint

Shows, inside every candle, how much was sold and bought at each price. Zoom in to read it:

- **Zoomed in**: numbers in each row. By default `Sell x Buy`; the **Numbers** input can show delta
  or total instead.
- **In between**: coloured rows only. The stronger the colour, the more one-sided the row.
- **Zoomed out**: one small triangle under each bar, up for more buying, down for more selling.

The outlined row is the price with the most volume. A mark on the left or right edge of a row is an
**imbalance**: selling there is at least **Imbalance Ratio** times the buying one row higher (left
mark), or buying is at least that many times the selling one row lower (right mark). The ratio is 3
by default; 0 hides the marks.

**Row Size** sets the height of a price row (0 is automatic). Rows cannot be finer than the trades
were saved. Footprint always uses every exchange that is switched on. Add one Footprint per chart.

Price rows are read for at most 7 days at a time, so on daily and longer bars only the newest bars
have them. Zoom in on an older stretch to read its rows, where they were saved.

## The six exchanges

**Binance, Coinbase, Kraken, OKX, Bybit and Bitstamp.** Any of them can be switched off in
Settings. An exchange that does not list your pair is shown as not available and left out. Each
exchange has its own terms for its data.

### How totals work

Sizes at the same price row are added together. Every total says which exchanges are in it. Nothing
is estimated for an exchange that is missing.

### USD, USDT and USDC

`BTC-USD`, `BTC-USDT` and `BTC-USDC` show the same total market, priced in the quote of the symbol
you opened. Prices from the other two are converted with a live rate from Kraken, and the section
says which were converted. While a needed rate is missing or old, that exchange is left out of the
live book.

Each exchange contributes one pair. It is normally the quote you asked for. For a USD symbol,
Binance and Bybit use their USDT pair, because their USD markets are very small.

Other quotes are not mixed: `BTC-EUR` uses only EUR pairs.

### How much can be open at once

One window follows up to 4 symbols, all your windows together up to 8, and a server streams up to 10
watched symbols plus the ones it records. Past a limit, or after switching symbols very fast, the
section says so and tries again by itself.

### When an exchange drops

An exchange leaves the live total at once when its connection is lost, it goes silent for 10
seconds, or its data no longer adds up (a missed message or a failed checksum). Its sizes are not
kept on screen. The section names what is missing, the rest keeps working, and the exchange returns
on its own after reconnecting. An exchange that blocks your country or region stays "Not available".

## History and its limits

The order book exists only live. Trades are different: the app can fill in some of the past.

| Where history comes from   | What it gives                                                                                  |
| -------------------------- | ---------------------------------------------------------------------------------------------- |
| Trades this app has saved  | Delta, CVD and footprint, for the times it was running and watching that symbol                |
| The exchanges' recent list | A short stretch before now (at most about a day, much less on some exchanges), with price rows |
| Binance's candle data      | Delta and CVD totals further back. **Binance only**, and no price rows                         |

So:

- **Long delta history is Binance only.** Older bars hold one exchange and newer bars several, which
  is why they look paler and CVD shows a diamond. How far back it reaches depends on the interval:
  much further on long intervals than on 1-minute bars. With Binance switched off there is no long
  history.
- **Footprint history starts short** and grows as trades are saved. Price rows cannot be recovered
  for old bars. The legend says from which date they exist.
- **Faded delta bars** hold one exchange while newer bars hold several, or only part of the trades of
  their time. A gap stays faded; the bar still running is not faded just for being unfinished.
- **Time the app was off is partly lost.** A bar can include an exchange for only some of its time,
  and once loading has finished it is not marked.
- History can arrive in steps: the legend says while it is still loading.

Order flow is not available in alerts, the strategy tester, replay, Ask AI, the MCP server or your
own scripts. It does not work on brick charts (Renko, Kagi and similar), with a higher-timeframe
input, or on `LOCAL:`, `BREADTH:`, `STATS:` and formula symbols. Depth on chart and the Order book
section do work on brick charts.

## Saved trades and disk space

Raw trades are never stored. The app keeps one small record per minute and exchange: how much was
bought and sold, in total and by price.

- A symbol is saved while someone views its order flow.
- **Record around the clock** adds up to 5 crypto pairs that are saved whenever the server (or the
  desktop app) is running, so their footprint history keeps growing.
- **Space limit**: 500 MB by default. Choose Off, a preset or your own number. When full, the oldest
  minutes are deleted first.
- **Keep for**: 7, 30 or 90 days, or until full.
- **Off** stops saving. What is already saved stays until you delete it.
- **Delete saved trades** removes everything.

The same page shows the space used, per symbol, and about how much each one adds a day. Saved trades
are shared by all users of a server and are **left out of backups**
([self-hosting](self-hosting.md#order-flow-data)).

A server streams at most 10 symbols at once (recorded pairs count), and one browser tab at most 4.

## Stocks: connecting a source

> **The four stock connectors were built from each company's documentation and tested only against
> simulated servers, never against a live account.** Expect problems, and please
> [report them](https://github.com/YavuzAkbay/TickerGlass/issues) without your keys or account
> numbers. The app labels them "Not yet tested with a live account".

Open **Settings → Data source → Level 2 → Stocks** (administrators only), pick a source, enter your
details, **Save**, log in if it asks, press **Test**, then **Use for stocks**. One source is in use
at a time. Test asks for `AAPL`; outside US market hours it can only confirm the connection.

Only US shares are supported (`AAPL`, `BRK.B`).

| Source              | Order book and depth on chart | Recent trades, delta, CVD, footprint | Login                                  |
| ------------------- | ----------------------------- | ------------------------------------ | -------------------------------------- |
| Databento           | yes                           | yes                                  | API key                                |
| Interactive Brokers | yes                           | no                                   | Your own gateway, about once a day     |
| Schwab              | yes                           | no                                   | In the browser, again every 7 days     |
| TradeStation        | yes                           | no                                   | In the browser; it may end after a day |

Stock history holds only what this app saved while you were watching: nothing is fetched for the
past, and recording around the clock is for crypto only.

### Databento

1. Create an account at databento.com and copy your API key.
2. Enter the key and a dataset (default `XNAS.ITCH`, Nasdaq), save, then test.

**Your plan and licence must include live order book data (Databento calls it MBP-10) for the
dataset.** Databento lists live
Nasdaq depth as commercial use only, and we have not confirmed whether any personal plan includes
it. Check with Databento before paying for anything.

The book has 10 price levels a side. It and the trades are those of the dataset's market only
(`XNAS.ITCH` is Nasdaq), not of every US exchange. Trades without a known buying or selling side are
left out. The server needs to reach `*.lsg.databento.com` on TCP port 13000.

**The connection to Databento is not encrypted.** Anyone on the network path can read the market
data. To log in, TickerGlass sends a one-way code made from your key, and the last 5 characters of
the key itself. The full key is not sent.

### Interactive Brokers

1. Run the **Client Portal Gateway** on the same computer or your private network, and log in to it
   in a browser. It asks again about once a day.
2. Your account needs a market depth (Level 2) subscription for the stock's exchange.
3. Enter the gateway address (default `https://localhost:5000`), save, then test.

- If the gateway uses its own certificate, turn on **Trust the gateway's self-signed certificate**.
- In Docker, `localhost` means the container, not your computer. Use an address of the gateway's
  machine that the container can reach, and make sure the gateway accepts connections from it.
- The address must be private or local; public addresses are refused.
- **Take over the session** logs out your other Interactive Brokers sessions.
- Only **one order book at a time**: a second stock waits until the first is closed.

### Schwab

1. Create an app at developer.schwab.com with the callback address `https://127.0.0.1`, and wait for
   it to be approved.
2. Enter the app key and secret and save.
3. Press **Log in**. After logging in, the browser lands on a page that may not load. Copy its whole
   address and paste it into TickerGlass right away: the code in it lasts only seconds.
4. Test.

Schwab asks you to log in again every 7 days, and allows one streaming connection per user, so
another program using it will interrupt this one.

### TradeStation

1. Ask TradeStation for an API key that includes market depth.
2. Enter the key and secret and save. The callback address (default `http://localhost:3000`) must be
   one your key allows.
3. Log in and paste the landing address as for Schwab, then test.

The book has up to 20 price levels a side. If you log in somewhere else and TradeStation stops the
stream, press **Test** to start it again. Some keys end the login after a day.

## Licences and sharing

Market data you pay for is usually licensed to one person. So a stock source is visible **only to
the administrator who connected it**, until that person turns on **Share with all users**. Only
that person can turn sharing on; any administrator can turn it off. Sharing may break your
agreement: check it first. Keys and logins are stored encrypted on your server and are never shown
again. The one exception is the login page address for Schwab and TradeStation, which contains the
app key: only the person who connected the source, or who just entered the keys, gets that link.

- Another administrator takes a source over only by entering all its keys again, by logging in with
  their own account, or, for Interactive Brokers, by changing the gateway address or account.
  Sharing then turns off, and the stock history saved from that source is deleted.
- Removing a source deletes its saved stock history.
- If the account that connected a source is disabled, the source stops and is no longer shared. If
  the account is deleted, the source and its saved history are deleted too.

## Troubleshooting

| You see                                          | What to do                                                                                                              |
| ------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------- |
| "No exchange is sending data", "Connection lost" | Check the server's internet connection. It recovers by itself                                                           |
| An exchange is "Not available"                   | Read the reason in the exchange list: the pair is not listed there, or the exchange is unreachable or blocks you        |
| "Waiting for the currency rate"                  | The USDT or USDC rate from Kraken has not arrived; that exchange returns when it does                                   |
| Best bid higher than best ask                    | Normal for a moment across exchanges. The spread shown is per exchange                                                  |
| "Connect a Level 2 source"                       | The stock needs a connected source that is in use, and must be a US share                                               |
| "Not shared with you"                            | The source belongs to the administrator who connected it                                                                |
| "Your Level 2 source has order books only"       | Delta, CVD and footprint for stocks need Databento                                                                      |
| "No order book has arrived"                      | Your plan or account probably lacks live order book data for that symbol, or the market is quiet                        |
| Footprint shows nothing                          | Zoom in; check the legend. Price rows may only be saved from now on                                                     |
| "Order flow can follow 4 symbols at once"        | Close an order book, or remove delta, CVD or footprint from another chart                                               |
| "The server is streaming too many symbols"       | Close some, or record fewer pairs                                                                                       |
| Live data works locally but not behind a proxy   | The proxy must pass WebSockets on `/ws`, which includes `/ws/flow` ([self-hosting](self-hosting.md#exposing-it-safely)) |

The technical contract is in [design/order-flow.md](design/order-flow.md).
