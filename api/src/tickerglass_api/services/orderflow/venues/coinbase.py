"""Coinbase Advanced Trade public feed: `level2`, `market_trades`, `heartbeats`.

`sequence_num` counts every message of a connection, so any jump is a gap. The `side` of a trade
is the maker's side (the AsyncAPI spec: "The maker's side of the trade", and seen live: BUY prints
at the best bid), so the aggressor is the opposite. A pair with an `alias` (BTC-USDC -> BTC-USD)
shares that pair's book and is left out; the preference order then reaches the real one."""

from datetime import datetime
from typing import Any

from ....providers.crypto.base import parse_time
from ..types import Level, Trade
from .base import Feed, Pair, Recent, Resync, Unavailable, Venue, mapping, recent_from, rows_of

TRADE_PAGE = 1000
TRADE_PAGES = 5


def _ms(stamp: Any) -> int:
    moment: datetime | None = parse_time(stamp)
    if moment is None:
        raise ValueError("bad timestamp")
    return int(moment.timestamp() * 1000)


def _trade(row: Any) -> Trade:
    side = str(row["side"]).upper()
    if side not in ("BUY", "SELL"):
        raise ValueError("bad side")
    return Trade(
        _ms(row["time"]),
        float(row["price"]),
        float(row["size"]),
        -1 if side == "BUY" else 1,
        str(row["trade_id"]),
    )


class CoinbaseFeed(Feed):
    def __init__(self, pair: Pair) -> None:
        super().__init__(pair)
        self._seq: int | None = None

    def subscribe_frames(self) -> list[Any]:
        return [
            {"type": "subscribe", "product_ids": [self.pair.id], "channel": channel}
            for channel in ("level2", "market_trades", "heartbeats")
        ]

    def handle(self, message: Any) -> list[Trade]:
        m = mapping(message)
        channel = m.get("channel")
        if m.get("type") == "error" or channel == "error":
            text = str(m.get("message") or "")
            if "product" in text.lower():
                raise Unavailable("Coinbase does not stream this pair")
            raise Resync("Coinbase stream error")
        seq = m.get("sequence_num")
        if isinstance(seq, int):
            if self._seq is not None and seq != self._seq + 1:
                raise Resync("gap in the message sequence")
            self._seq = seq
        trades: list[Trade] = []
        for event in m.get("events") or ():
            if channel == "l2_data":
                bids: list[Level] = []
                asks: list[Level] = []
                for u in event.get("updates") or ():
                    side = bids if u["side"] == "bid" else asks
                    side.append((float(u["price_level"]), float(u["new_quantity"])))
                if event.get("type") == "snapshot":
                    self.book.load(bids, asks)
                    self.ready = True
                elif self.ready:
                    self.book.apply(bids, asks)
            elif channel == "market_trades":
                trades += [_trade(r) for r in event.get("trades") or ()]
        trades.sort(key=lambda t: t.time_ms)
        return trades


class CoinbaseVenue(Venue):
    id = "coinbase"
    name = "Coinbase"
    url = "wss://advanced-trade-ws.coinbase.com"
    rest_url = "https://api.coinbase.com"
    #: The BTC snapshot alone is over 4 MB.
    max_frame_bytes = 32 * 1024 * 1024

    def load_markets(self) -> dict[tuple[str, str], str]:
        body = self.http.get("/api/v3/brokerage/market/products", {"product_type": "SPOT"})
        out: dict[tuple[str, str], str] = {}
        for p in rows_of(mapping(body).get("products"), "products"):
            base, quote = p.get("base_currency_id"), p.get("quote_currency_id")
            if not base or not quote or p.get("alias") or p.get("is_disabled"):
                continue
            if p.get("trading_disabled") or p.get("status") == "delisted":
                continue
            out[(str(base).upper(), str(quote).upper())] = str(p["product_id"])
        return out

    def feed(self, pair: Pair) -> Feed:
        return CoinbaseFeed(pair)

    def recent_trades(self, pair: Pair, since_ms: int, now_ms: int) -> Recent:
        path = f"/api/v3/brokerage/market/products/{pair.id}/ticker"
        # Without `start` and `end` the answer is only the newest 100.
        end = now_ms // 1000 + 1
        params = {"limit": str(TRADE_PAGE), "start": str(since_ms // 1000), "end": str(end)}
        trades: list[Trade] = []
        for _ in range(TRADE_PAGES):
            body = self.http.get(path, params)
            page = [_trade(r) for r in rows_of(mapping(body).get("trades"), "ticker")]
            if not page:
                break
            trades += page
            oldest = min(t.time_ms for t in page)
            # `end` is in whole seconds; the overlap is de-duplicated by trade id.
            nxt = oldest // 1000 + 1
            if oldest <= since_ms or len(page) < TRADE_PAGE or nxt == end:
                break
            end = nxt
            params = {**params, "end": str(end)}
        return recent_from(trades, now_ms)
