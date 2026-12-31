# Design: order flow (Level 2, trades, delta, CVD, footprint)

Order book, recent trades, volume delta, CVD, depth on the chart and footprint. Crypto comes from
six exchanges without a key and is totalled across them; stocks come from a source the user
connects. This file is the contract between the API, the packages and the web app.

## Decisions

- **Independent of the price provider.** `services/orderflow/` is its own service. A `BTC-USD`
  chart on Yahoo bars still has crypto depth.
- **Exchanges:** `binance`, `coinbase`, `kraken`, `okx`, `bybit`, `bitstamp`. Each can be switched off.
- **USD, USDT and USDC are one market.** `BTC-USD`, `BTC-USDT` and `BTC-USDC` all show the same
  total, priced in the quote of the requested symbol. Rates are live (Kraken `USDT/USD`,
  `USDC/USD`); while a needed rate is missing or older than 120 s, that exchange is left out of the
  live book (history converts with the rate saved with the trades, else the last one seen). Any
  other quote (`EUR`, `BTC`) matches only itself. An exchange with several matching pairs uses one:
  the requested quote first, then USD, USDT, USDC.
  Binance and Bybit differ for a USD request: they use USDT, then USDC, then USD, because their USD
  markets are tiny side markets (2026-12-31: 14.7 BTC a day on Binance `BTCUSD`, 26,301 on
  `BTCUSDT`).
- **Nothing is estimated.** Every total names the exchanges in it.
- **Own socket** `/ws/flow`, so book frames never push ticks or alerts out of the `/ws` queue.

## Units

Times are unix **seconds** for bars and **milliseconds** for trades and book frames. Sizes are in
the base asset (shares for stocks). `buy` is volume whose aggressor bought (lifted the ask), `sell`
is volume whose aggressor sold. Delta is `buy - sell`.

## Socket `/ws/flow`

Client frames:

```json
{"op": "subscribe", "symbol": "BTC-USD", "channels": ["book", "trades", "bars"], "step": 10, "levels": 25}
{"op": "unsubscribe", "symbol": "BTC-USD"}
{"op": "ping"}
```

A second `subscribe` for a symbol replaces its channels, step and levels. `step` null means
automatic. `levels` is 5 to 200 rows a side (default 25). Limits: 4 symbols a connection, 8 symbols
and 12 sockets a user, and 10 watched symbols a server plus up to 5 recorded ones. Beyond them the
answer is an `error` frame with a `code`.

Server frames:

```ts
type VenueState = 'live' | 'connecting' | 'stale' | 'unavailable' | 'off';
interface VenueStatus {
  id: string; // 'kraken', or a stock source id
  name: string;
  state: VenueState;
  pair: string | null; // 'BTC/USDT'
  converted: boolean; // prices converted from another quote
  reason?: string; // plain sentence for unavailable / stale
}
interface StatusFrame {
  type: 'status';
  symbol: string;
  kind: 'crypto' | 'stock' | 'none';
  source: string | null; // stock source id
  capabilities: { depth: boolean; trades: boolean };
  venues: VenueStatus[];
  reason?: 'no_source' | 'not_shared' | 'unsupported'; // with kind 'none'
}
interface BookFrame {
  type: 'book';
  symbol: string;
  t: number;
  step: number;
  steps: number[]; // steps: offered groupings
  venues: string[]; // in this total; `mask` bit i = venues[i]
  bids: [price: number, size: number, mask: number, full: 0 | 1][]; // best first
  asks: [price: number, size: number, mask: number, full: 0 | 1][]; // best first
  best: {
    bid: { price: number; size: number; venue: string } | null;
    ask: { price: number; size: number; venue: string } | null;
  };
  spread: { value: number; venue: string } | null; // tightest single-exchange spread, never < 0
  mid: number | null;
  imbalance: number | null; // -1..1, within 0.5% of mid, narrowed to the range all venues cover
  share: Record<string, number>; // venue -> part of the size in that range, 0..1
}
interface TradesFrame {
  type: 'trades';
  symbol: string;
  snapshot: boolean; // snapshot: replaces what is shown
  trades: [timeMs: number, price: number, size: number, side: 1 | -1, venue: string][]; // oldest first
}
interface BarsFrame {
  // the running minute, at most once a second
  type: 'bars';
  symbol: string;
  t: number; // minute start
  buy: Record<string, number>;
  sell: Record<string, number>; // by venue
  step: number;
  levels: [price: number, buy: number, sell: number][];
}
interface ErrorFrame {
  type: 'error';
  code: string;
  message: string;
  symbol?: string;
  retryAfter?: number; // seconds, with slow_down
}
```

`ping` is answered with `{"type": "pong"}`; the client replaces a socket that is silent for 45 s.
Error codes: `bad_request`; `too_many_symbols` (this connection, or a stock source's own limit; the
message says which), `too_many_user_symbols`, `too_many_active`, `slow_down` (symbols changed too
fast) and `too_many_sockets` (the socket is then closed with 4429). The web app asks again for a
refused symbol after about 15 s, or `retryAfter`, and waits about 30 s before a new socket after 4429. In `bars`, a venue that dropped
keeps what it traded in that minute; only the book total loses it at once. `step` is 0 and `levels`
empty before the first trade of the minute.

`full` is 1 when every venue in `venues` reaches that price. A price row is the lower edge of its
group for bids and asks alike (`floor(price / step) * step`). `book` is sent at most 4 times a second and only
the newest waits; `trades` is batched (100 ms) and keeps the newest 500.

A venue leaves the total at once on a sequence gap, a bad checksum, a crossed book, an unreadable
frame, a lost connection or 10 s without any message (heartbeats count). Its size is never kept on
screen. A refused connection or pair is tried again after 5 minutes.

## REST

`GET /api/orderflow/bars?symbol&interval&from&to&venues=all|binance&levels=0|1&step=`

```ts
interface FlowBars {
  symbol: string;
  interval: string;
  t: number[];
  buy: number[];
  sell: number[]; // ascending bar open times, only bars with data
  coverage: number[]; // bit i = venues[i] is in the bar
  partial: (0 | 1)[]; // 1: the bar's minutes are not all covered
  venues: string[];
  levels?: { step: number; rows: [price: number, buy: number, sell: number][][] }; // by bar
  levelsFrom: number | null; // oldest time with price levels
  capabilities: { depth: boolean; trades: boolean };
  pending: boolean; // something is still being fetched: ask again
}
```

Bar times follow the interval (UTC days, Monday weeks). 422 `{code: "bad_interval"}` or
`{code: "bad_range"}`; 404 `{code: "no_source"}` for a symbol nothing serves; 501
`{code: "no_trades"}` for a depth-only source; 503 `{code: "temporarily_unavailable"}` when nothing
can be served because a market list or rate cannot be read; 429 `{code: "too_many_requests"}`. The
web app keeps what it has and retries the last two. One request reads at most 366 days (older bars
are paged with `to`) and gives price levels for its newest 7 days at most. While `pending`, the web
app asks again after 1.5 s, then with longer waits.
Minutes come from memory, then `flow_minutes`, then recent trades over REST, then (totals only)
Binance's taker buy volume.

`GET /api/orderflow/settings` (admin for `PUT` and `DELETE /api/orderflow/history`)

```ts
interface FlowSettings {
  venues: { id: string; name: string; enabled: boolean; state: VenueState | null }[];
  storage: {
    maxBytes: number; // 0: save nothing
    keepDays: number | null;
    record: string[];
    usedBytes: number;
    oldest: number | null;
    newest: number | null;
    symbols: {
      symbol: string;
      bytes: number;
      from: number;
      to: number;
      bytesPerDay: number | null;
    }[];
  };
}
// PUT body: { venues?: Record<string, boolean>, maxBytes?, keepDays?, record? }
```

`GET /api/orderflow/sources`, `PUT|DELETE /sources/{id}/config`, `POST /sources/{id}/login`,
`POST /sources/{id}/test`, `PUT /sources/active` (admin only):

```ts
interface FlowSource {
  id: 'databento' | 'ibkr' | 'schwab' | 'tradestation';
  name: string;
  description: string;
  capabilities: { depth: boolean; trades: boolean };
  fields: ConfigField[]; // as in GET /providers; secrets carry no value
  login: null | {
    state: 'needed' | 'ok' | 'expiring' | 'expired';
    url: string | null;
    expiresAt: number | null;
  };
  configured: boolean;
  active: boolean;
  shared: boolean;
  tested: false;
  terms: string | null;
}
// GET: { active: string | null, sources: FlowSource[] }
// login.url is null until saved, and for an admin who neither owns the source nor entered its keys
// PUT config body: { values: Record<string, string | null>, shared?: boolean }
// PUT active body: { id: string | null }    login body: { redirect: string }
// test answer: { ok: boolean, symbol: string, error?: string, code?: string }
```

Credentials and tokens are sealed with `SecretBox`. By default only the admin who connected a
source sees its data (`shared` false), on the socket and over REST alike.

## Package contract

Engine:

```ts
interface DepthLevel { price: number; size: number; side: 'bid' | 'ask'; full: boolean; label?: string }
chart.setDepth(d: { step: number; levels: readonly DepthLevel[] } | null): void;
interface FootprintData {
  step: number;
  /** Bar open time (unix s) -> rows ascending by price: [price, buy, sell]. */
  bars: ReadonlyMap<number, readonly (readonly [number, number, number])[]>;
}
chart.setFootprint(d: FootprintData | null): void;
interface StudyFootprintMeta {
  type: 'footprint'; id: string; title: string; visible: boolean;
  display: 'bidAsk' | 'delta' | 'total'; imbalance: number;   // ratio, 0 hides the marks
  colors: string[];                                           // buy, sell, busiest price, text
}
```

Neither is part of autoscale or `getState()`.

Indicators: a definition may declare `usesOrderFlow` (a boolean from its inputs, like
`usesOptions`) and `orderFlowVenues` (`'all' | 'binance'` from its inputs). Its step reads
`c.flow.buy[i]`, `c.flow.sell[i]` (NaN without data) and `c.flow.coverage[i]` (bit mask, 0 without
data, plus `FLOW_PARTIAL` on a finished bar with only part of the trades) and `c.flow.newest` (coverage of the newest
bar with data). The host supplies aligned columns with `runtime.setOrderFlow(venues, { buy, sell, coverage })`
and `runtime.updateOrderFlow(venues, from, cols)`; until then such an instance is `waiting`. The flow
never travels in `RuntimeContext`. Built-ins: `volume-delta`, `cvd`, `footprint` (which computes
nothing: it only declares the output, and the web app feeds the engine).

## Storage

`flow_minutes`, primary key (`source`, `symbol`, `venue`, `minute`): `buy`, `sell`, `trades`,
`step`, `levels` (zlib-compressed), `rate`, `complete`, `size`. `symbol` is the pair used on the
exchange, so symbols that resolve to the same pair there share rows (`BTC-USD` and `BTC-USDT` on
Binance). Prices are stored in the venue's own quote and converted when
read, with the rate saved in the row (`rate`). Raw trades are never stored. The limit counts an estimate of
the bytes on disk (`size`); the oldest minutes go first. Left out of backups.

## Not in this version

Liquidity heatmap, order entry, futures and perpetuals, options depth, and order flow in alerts,
backtests, replay, Ask AI or MCP.
