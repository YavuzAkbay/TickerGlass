"""Bitstamp `order_book_X` (the whole top 100 in every message, so there is no sequence to lose)
and `live_trades_X`. A trade's `type` is 0 for a buy and 1 for a sell, the taker's side (in a
type-1 trade the sell order id is the newer one)."""

from typing import Any

from ..types import Trade
from .base import Feed, Pair, Recent, Resync, Venue, levels, mapping, recent_from, rows_of

DEPTH = 100


def _side(value: Any) -> Any:
    kind = int(value)
    if kind not in (0, 1):
        raise ValueError("bad trade type")
    return 1 if kind == 0 else -1


class BitstampFeed(Feed):
    def subscribe_frames(self) -> list[Any]:
        return [
            {"event": "bts:subscribe", "data": {"channel": f"{channel}_{self.pair.id}"}}
            for channel in ("order_book", "live_trades")
        ]

    def handle(self, message: Any) -> list[Trade]:
        m = mapping(message)
        event, channel = m.get("event"), str(m.get("channel") or "")
        if event in ("bts:request_reconnect", "bts:error"):
            raise Resync("Bitstamp asked to reconnect")
        data = mapping(m.get("data"))
        if event == "data" and channel.startswith("order_book_"):
            self.book.load(levels(data["bids"]), levels(data["asks"]))
            self.book.capped(DEPTH)
            self.ready = True
        elif event == "trade" and channel.startswith("live_trades_"):
            return [
                Trade(
                    int(data["microtimestamp"]) // 1000,
                    float(data["price_str"]),
                    float(data["amount_str"]),
                    _side(data["type"]),
                    str(data["id"]),
                )
            ]
        return []


class BitstampVenue(Venue):
    id = "bitstamp"
    name = "Bitstamp"
    url = "wss://ws.bitstamp.net"
    rest_url = "https://www.bitstamp.net"
    ping_frame = {"event": "bts:heartbeat"}

    def load_markets(self) -> dict[tuple[str, str], str]:
        out: dict[tuple[str, str], str] = {}
        for item in rows_of(self.http.get("/api/v2/markets/", {}), "markets"):
            if item.get("market_type", "SPOT") != "SPOT" or item.get("trading") != "Enabled":
                continue
            base, quote = item.get("base_currency"), item.get("counter_currency")
            if base and quote:
                out[(str(base).upper(), str(quote).upper())] = str(item["market_symbol"])
        return out

    def feed(self, pair: Pair) -> Feed:
        return BitstampFeed(pair)

    def recent_trades(self, pair: Pair, since_ms: int, now_ms: int) -> Recent:
        window = "hour" if now_ms - since_ms <= 3_600_000 else "day"
        rows = self.http.get(f"/api/v2/transactions/{pair.id}/", {"time": window})
        trades = [
            Trade(
                int(r["date"]) * 1000,
                float(r["price"]),
                float(r["amount"]),
                _side(r["type"]),
                str(r["tid"]),
            )
            for r in rows_of(rows, "transactions")
        ]
        return recent_from(trades, now_ms)
