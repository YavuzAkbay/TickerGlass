"""OKX v5 public `books` (400 levels: a snapshot, then updates chained by `prevSeqId` ->
`seqId`) and `trades`. `side` is the taker's."""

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

DEPTH = 400
TRADE_PAGE = 100
TRADE_PAGES = 10


def _trade(row: Any) -> Trade:
    if row["side"] not in ("buy", "sell"):
        raise ValueError("bad side")
    return Trade(
        int(row["ts"]),
        float(row["px"]),
        float(row["sz"]),
        1 if row["side"] == "buy" else -1,
        str(row["tradeId"]),
    )


class OkxFeed(Feed):
    def __init__(self, pair: Pair) -> None:
        super().__init__(pair)
        self._seq: int | None = None

    def subscribe_frames(self) -> list[Any]:
        args = [{"channel": c, "instId": self.pair.id} for c in ("books", "trades")]
        return [{"op": "subscribe", "args": args}]

    def handle(self, message: Any) -> list[Trade]:
        m = mapping(message)
        event = m.get("event")
        if event == "error":
            if str(m.get("code")) == "60018":
                raise Unavailable("OKX does not stream this pair")
            raise Resync("OKX stream error")
        if event is not None:
            return []
        channel = mapping(m.get("arg")).get("channel")
        if channel == "trades":
            return [_trade(r) for r in m.get("data") or ()]
        if channel != "books":
            return []
        snapshot = m.get("action") == "snapshot"
        for data in m.get("data") or ():
            if snapshot:
                self.book.load(levels(data["bids"]), levels(data["asks"]))
                self.ready = True
            elif self.ready:
                if int(data["prevSeqId"]) != self._seq:
                    raise Resync("gap in the order book sequence")
                self.book.apply(levels(data["bids"]), levels(data["asks"]))
            else:
                continue
            self._seq = int(data["seqId"])
            self.book.capped(DEPTH)
        return []


class OkxVenue(Venue):
    id = "okx"
    name = "OKX"
    url = "wss://ws.okx.com:443/ws/v5/public"
    rest_url = "https://www.okx.com"
    ping_frame = "ping"

    def decode(self, raw: str | bytes) -> Any:
        return None if raw in ("pong", b"pong") else super().decode(raw)

    def load_markets(self) -> dict[tuple[str, str], str]:
        body = mapping(self.http.get("/api/v5/public/instruments", {"instType": "SPOT"}))
        return {
            (str(i["baseCcy"]).upper(), str(i["quoteCcy"]).upper()): str(i["instId"])
            for i in rows_of(body.get("data"), "instruments")
            if i.get("state") == "live"
        }

    def feed(self, pair: Pair) -> Feed:
        return OkxFeed(pair)

    def recent_trades(self, pair: Pair, since_ms: int, now_ms: int) -> Recent:
        trades: list[Trade] = []
        params = {"instId": pair.id, "limit": str(TRADE_PAGE)}
        for _ in range(TRADE_PAGES):
            body = mapping(self.http.get("/api/v5/market/history-trades", params))
            page = [_trade(r) for r in rows_of(body.get("data"), "history-trades")]
            if not page:
                break
            trades += page
            if page[-1].time_ms <= since_ms or len(page) < TRADE_PAGE:
                break
            params = {**params, "type": "1", "after": page[-1].id}
        return recent_from(trades, now_ms)
