"""Binance spot: the diff depth stream over a REST snapshot, sequenced as documented in "How to
manage a local order book correctly" (web-socket-streams.md), and aggregate trades."""

from collections.abc import Mapping
from typing import Any

from ....providers.crypto.binance import Binance
from ..types import Trade
from .base import Feed, Pair, Recent, Resync, Venue, levels, mapping, recent_from, rows_of

SNAPSHOT_LIMIT = 5000
#: Events buffered while the snapshot is on its way (100 ms each).
MAX_BUFFER = 3000
TRADE_PAGE = 1000
#: Each page takes a second or two; klines already give the totals, so this is for price levels.
TRADE_PAGES = 4


def _trade(row: Mapping[str, Any]) -> Trade:
    # `m`: the buyer was the maker, so the aggressor sold.
    return Trade(
        int(row["T"]), float(row["p"]), float(row["q"]), -1 if row["m"] else 1, str(row["a"])
    )


class BinanceFeed(Feed):
    def __init__(self, pair: Pair) -> None:
        super().__init__(pair)
        self._buffer: list[Mapping[str, Any]] = []
        self._last: int | None = None

    def subscribe_frames(self) -> list[Any]:
        s = self.pair.id.lower()
        return [{"method": "SUBSCRIBE", "params": [f"{s}@depth@100ms", f"{s}@aggTrade"], "id": 1}]

    def handle(self, message: Any) -> list[Trade]:
        m = mapping(message)
        kind = m.get("e")
        if kind == "aggTrade":
            return [_trade(m)]
        if kind == "depthUpdate":
            if self._last is None:
                self._buffer.append(m)
                if len(self._buffer) > MAX_BUFFER:
                    raise Resync("depth snapshot never arrived")
            else:
                self._apply(m)
        elif "error" in m or ("code" in m and "msg" in m):
            raise Resync("Binance stream error")
        return []

    def _apply(self, event: Mapping[str, Any]) -> None:
        assert self._last is not None
        first, final = int(event["U"]), int(event["u"])
        if final <= self._last:
            return
        if first > self._last + 1:
            raise Resync("gap in the depth stream")
        self.book.apply(levels(event["b"]), levels(event["a"]))
        self._last = final

    def wants_snapshot(self) -> bool:
        # Only once events are buffering, so the snapshot cannot precede the stream.
        return self._last is None and bool(self._buffer)

    def apply_snapshot(self, snapshot: Any) -> bool:
        last = int(snapshot["lastUpdateId"])
        if not self._buffer or last < int(self._buffer[0]["U"]):
            return False
        bids, asks = levels(snapshot["bids"]), levels(snapshot["asks"])
        self.book.load(bids, asks)
        self.book.bid_floor = bids[-1][0] if len(bids) >= SNAPSHOT_LIMIT else None
        self.book.ask_ceiling = asks[-1][0] if len(asks) >= SNAPSHOT_LIMIT else None
        self._last = last
        buffered, self._buffer = self._buffer, []
        for event in buffered:
            self._apply(event)
        self.ready = True
        return True

    def outran_snapshot(self) -> bool:
        """The market moved past what the snapshot covered."""
        bid, ask = self.book.bids.best(), self.book.asks.best()
        floor, ceiling = self.book.bid_floor, self.book.ask_ceiling
        return bool(
            (floor is not None and bid is not None and bid <= floor)
            or (ceiling is not None and ask is not None and ask >= ceiling)
        )


class BinanceVenue(Venue):
    id = "binance"
    name = "Binance"
    url = "wss://data-stream.binance.vision/ws"
    rest_url = "https://data-api.binance.vision"
    ping_frame = {"method": "LIST_SUBSCRIPTIONS", "id": 2}
    max_frame_bytes = 8 * 1024 * 1024

    def load_markets(self) -> dict[tuple[str, str], str]:
        return {(m.base, m.quote): m.id for m in Binance(self.http).load_markets()}

    def feed(self, pair: Pair) -> Feed:
        return BinanceFeed(pair)

    def depth_snapshot(self, pair: Pair) -> Any:
        return self.http.get("/api/v3/depth", {"symbol": pair.id, "limit": str(SNAPSHOT_LIMIT)})

    def recent_trades(self, pair: Pair, since_ms: int, now_ms: int) -> Recent:
        trades: list[Trade] = []
        params = {"symbol": pair.id, "limit": str(TRADE_PAGE)}
        for _ in range(TRADE_PAGES):
            rows = rows_of(self.http.get("/api/v3/aggTrades", params), "aggTrades")
            if not rows:
                break
            trades += [_trade(r) for r in rows]
            first = int(rows[0]["a"])
            if int(rows[0]["T"]) <= since_ms or first <= 0:
                break
            params = {**params, "fromId": str(max(0, first - TRADE_PAGE))}
        return recent_from(trades, now_ms)

    def klines(self, pair: Pair, interval: str, start_ms: int, end_ms: int) -> list[Any]:
        """Up to 1000 kline rows opening in [start_ms, end_ms]. Blocking."""
        params = {
            "symbol": pair.id,
            "interval": interval,
            "startTime": str(start_ms),
            "endTime": str(end_ms),
            "limit": "1000",
        }
        return rows_of(self.http.get("/api/v3/klines", params), "klines")
