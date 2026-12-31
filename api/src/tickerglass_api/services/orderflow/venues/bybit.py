"""Bybit v5 spot `orderbook.200` (a snapshot, then deltas) and `publicTrade`. A trade's `S` is the
taker's side. REST gives only the last 60 trades.

The docs ask to replace the book on every snapshot and on `u` = 1 (their service restarted). They
do not promise that `u` counts up by one; it did on every delta seen live, so a jump is taken as a
lost message and the book is read again."""

from typing import Any

from ..types import Trade
from .base import (
    Feed,
    Pair,
    Recent,
    Resync,
    Unavailable,
    Venue,
    levels,
    mapping,
    recent_from,
    rows_of,
)

DEPTH = 200


def _side(value: Any) -> Any:
    if value not in ("Buy", "Sell"):
        raise ValueError("bad side")
    return 1 if value == "Buy" else -1


class BybitFeed(Feed):
    def __init__(self, pair: Pair) -> None:
        super().__init__(pair)
        self._u: int | None = None

    def subscribe_frames(self) -> list[Any]:
        s = self.pair.id
        return [{"op": "subscribe", "args": [f"orderbook.{DEPTH}.{s}", f"publicTrade.{s}"]}]

    def handle(self, message: Any) -> list[Trade]:
        m = mapping(message)
        if m.get("success") is False:
            raise Unavailable("Bybit refused this pair")
        topic = str(m.get("topic") or "")
        if topic.startswith("publicTrade."):
            return [
                Trade(int(r["T"]), float(r["p"]), float(r["v"]), _side(r["S"]), str(r["i"]))
                for r in m.get("data") or ()
            ]
        if not topic.startswith("orderbook."):
            return []
        data = m["data"]
        if m.get("type") == "snapshot" or int(data["u"]) == 1:
            self.book.load(levels(data["b"]), levels(data["a"]))
            self.ready = True
        elif self.ready:
            if self._u is None or int(data["u"]) != self._u + 1:
                raise Resync("gap in the order book sequence")
            self.book.apply(levels(data["b"]), levels(data["a"]))
        else:
            return []
        self._u = int(data["u"])
        self.book.capped(DEPTH)
        return []


class BybitVenue(Venue):
    id = "bybit"
    name = "Bybit"
    url = "wss://stream.bybit.com/v5/public/spot"
    rest_url = "https://api.bybit.com"
    ping_frame = {"op": "ping"}

    def load_markets(self) -> dict[tuple[str, str], str]:
        body = mapping(self.http.get("/v5/market/instruments-info", {"category": "spot"}))
        return {
            (str(i["baseCoin"]).upper(), str(i["quoteCoin"]).upper()): str(i["symbol"])
            for i in rows_of(mapping(body.get("result")).get("list"), "instruments-info")
            if i.get("status") == "Trading"
        }

    def feed(self, pair: Pair) -> Feed:
        return BybitFeed(pair)

    def recent_trades(self, pair: Pair, since_ms: int, now_ms: int) -> Recent:
        params = {"category": "spot", "symbol": pair.id, "limit": "60"}
        body = mapping(self.http.get("/v5/market/recent-trade", params))
        trades = [
            Trade(
                int(r["time"]),
                float(r["price"]),
                float(r["size"]),
                _side(r["side"]),
                str(r["execId"]),
            )
            for r in rows_of(mapping(body.get("result")).get("list"), "recent-trade")
        ]
        return recent_from(trades, now_ms)
