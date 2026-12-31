"""Kraken WebSocket v2 `book` (checksummed) and `trade`. Numbers are decoded as their text so the
checksum sees what was sent. A trade's `side` is the taker's (REST: "b" / "s")."""

import json
from typing import Any

from ....providers.crypto.base import parse_time
from ....providers.crypto.kraken import Kraken
from ..book import checksum_text, kraken_checksum
from ..types import Trade
from .base import Feed, Pair, Recent, Resync, Unavailable, Venue, mapping

DEPTH = 1000
TRADE_PAGES = 5
#: How far back REST trades are asked for (it pages forwards, so the start has to be near).
LOOKBACK_MS = 3_600_000


class KrakenFeed(Feed):
    def __init__(self, pair: Pair) -> None:
        super().__init__(pair)
        #: Each level as the checksum spells it, by price. Built from the text as sent; may
        #: hold levels cut off the book, which the checksum never reads.
        self._bids: dict[float, str] = {}
        self._asks: dict[float, str] = {}

    def subscribe_frames(self) -> list[Any]:
        symbol = [self.pair.label]
        return [
            {
                "method": "subscribe",
                "params": {"channel": "book", "symbol": symbol, "depth": DEPTH},
            },
            {
                "method": "subscribe",
                "params": {"channel": "trade", "symbol": symbol, "snapshot": False},
            },
        ]

    def handle(self, message: Any) -> list[Trade]:
        m = mapping(message)
        if m.get("success") is False:
            raise Unavailable("Kraken refused this pair")
        channel = m.get("channel")
        if channel == "book":
            for data in m.get("data") or ():
                self._book(data, snapshot=m.get("type") == "snapshot")
        elif channel == "trade" and m.get("type") == "update":
            out = []
            for r in m.get("data") or ():
                moment = parse_time(r["timestamp"])
                if moment is None or r["side"] not in ("buy", "sell"):
                    raise ValueError("bad trade")
                out.append(
                    Trade(
                        int(moment.timestamp() * 1000),
                        float(r["price"]),
                        float(r["qty"]),
                        1 if r["side"] == "buy" else -1,
                        str(r["trade_id"]),
                    )
                )
            return out
        return []

    def _book(self, data: Any, *, snapshot: bool) -> None:
        if snapshot:
            self._bids.clear()
            self._asks.clear()
            self.book.load((), ())
        elif not self.ready:
            return
        for key, side, texts in (
            ("bids", self.book.bids, self._bids),
            ("asks", self.book.asks, self._asks),
        ):
            for level in data.get(key) or ():
                price_text, qty_text = str(level["price"]), str(level["qty"])
                price, qty = float(price_text), float(qty_text)
                side.set(price, qty)
                if qty > 0:
                    texts[price] = checksum_text(price_text) + checksum_text(qty_text)
                else:
                    texts.pop(price, None)
        self.book.capped(DEPTH)
        for side, texts in ((self.book.bids, self._bids), (self.book.asks, self._asks)):
            if len(texts) > 2 * DEPTH:
                for price in [p for p in texts if p not in side.sizes]:
                    del texts[price]
        self.ready = True
        expected = data.get("checksum")
        if expected is not None and self.checksum() != int(expected):
            raise Resync("order book checksum mismatch")

    def checksum(self) -> int:
        top = []
        for side, texts in ((self.book.asks, self._asks), (self.book.bids, self._bids)):
            rows = []
            for price, _ in side:
                rows.append(texts[price])
                if len(rows) == 10:
                    break
            top.append(rows)
        return kraken_checksum(top[0], top[1])


class KrakenVenue(Venue):
    id = "kraken"
    name = "Kraken"
    url = "wss://ws.kraken.com/v2"
    rest_url = "https://api.kraken.com"
    ping_frame = {"method": "ping"}
    max_frame_bytes = 8 * 1024 * 1024

    def decode(self, raw: str | bytes) -> Any:
        return json.loads(raw, parse_float=str)

    def load_markets(self) -> dict[tuple[str, str], str]:
        return {(m.base, m.quote): m.id for m in Kraken(self.http).load_markets()}

    def feed(self, pair: Pair) -> Feed:
        return KrakenFeed(pair)

    def recent_trades(self, pair: Pair, since_ms: int, now_ms: int) -> Recent:
        start = max(since_ms, now_ms - LOOKBACK_MS)
        cursor = str(start * 1_000_000)
        trades: dict[str, Trade] = {}
        hi = now_ms
        for page_no in range(TRADE_PAGES):
            body = mapping(self.http.get("/0/public/Trades", {"pair": pair.id, "since": cursor}))
            result = mapping(body.get("result"))
            rows = next((v for k, v in result.items() if k != "last"), None)
            if body.get("error") or not isinstance(rows, list):
                raise ValueError("unexpected Trades payload")
            for i, r in enumerate(rows):
                ident = str(r[6]) if len(r) > 6 else f"{cursor}:{i}"
                trades[ident] = Trade(
                    int(float(r[2]) * 1000),
                    float(r[0]),
                    float(r[1]),
                    1 if r[3] == "b" else -1,
                    ident,
                )
            if len(rows) < 1000:
                break
            cursor = str(result.get("last"))
            if page_no == TRADE_PAGES - 1:
                hi = max(t.time_ms for t in trades.values()) - 1
        return Recent(sorted(trades.values(), key=lambda t: t.time_ms), start, hi)
