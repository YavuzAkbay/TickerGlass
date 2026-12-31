"""A fake exchange world for the order flow tests: REST answers for every venue (`FakeRest`, a
`Send`) and one WebSocket queue per venue (`VenueNet`, a `ConnectFactory`). No network."""

import json
import time
import urllib.parse
from collections.abc import Mapping
from pathlib import Path
from typing import Any

from ws_fake import FakeConn

FIXTURES = Path(__file__).parent / "fixtures" / "orderflow"
HOSTS = {
    "data-stream.binance.vision": "binance",
    "advanced-trade-ws.coinbase.com": "coinbase",
    "ws.kraken.com": "kraken",
    "ws.okx.com": "okx",
    "stream.bybit.com": "bybit",
    "ws.bitstamp.net": "bitstamp",
}
VENUES = tuple(HOSTS.values())


def fixture(venue: str) -> Any:
    return json.loads((FIXTURES / f"{venue}.json").read_text())


class VenueNet:
    """Every connect makes a new `FakeConn`; `conn(venue)` is the newest. `refuse[venue]` is
    raised instead."""

    def __init__(self) -> None:
        self.conns: dict[str, list[FakeConn]] = {v: [] for v in VENUES}
        self.refuse: dict[str, Exception] = {}

    async def __call__(self, url: str, headers: Mapping[str, str]) -> FakeConn:
        venue = HOSTS[urllib.parse.urlsplit(url).hostname or ""]
        if venue in self.refuse:
            raise self.refuse[venue]
        conn = FakeConn()
        self.conns[venue].append(conn)
        return conn

    def conn(self, venue: str) -> FakeConn:
        return self.conns[venue][-1]

    def up(self, venue: str, count: int = 1) -> bool:
        return len(self.conns[venue]) >= count and bool(self.conns[venue][-1].sent)


class FakeRest:
    """A `Send`. `pairs` are (base, quote) listed by every venue; `trades[venue]` holds
    (ms, price, size, side) newest first; `klines` rows are Binance's."""

    def __init__(self) -> None:
        self.pairs = [("BTC", "USD"), ("BTC", "USDT"), ("ETH", "USD")]
        #: Binance has no USD pair, so conversion is exercised.
        self.unlisted: set[tuple[str, str, str]] = {("binance", "BTC", "USD")}
        self.trades: dict[str, list[tuple[int, float, float, int]]] = {}
        self.klines: list[list[Any]] = []
        self.rate = 1.0
        self.calls: list[str] = []
        self.down: set[str] = set()

    def listed(self, venue: str) -> list[tuple[str, str]]:
        return [p for p in self.pairs if (venue, *p) not in self.unlisted]

    def __call__(
        self, url: str, headers: Mapping[str, str], timeout: float, data: bytes | None = None
    ) -> tuple[int, Mapping[str, str], bytes]:
        parts = urllib.parse.urlsplit(url)
        self.calls.append(url)
        if (parts.hostname or "") in self.down:
            raise OSError("down")
        query = dict(urllib.parse.parse_qsl(parts.query))
        return 200, {}, json.dumps(self.body(parts.hostname or "", parts.path, query)).encode()

    def body(self, host: str, path: str, query: dict[str, str]) -> Any:
        if host == "api.kraken.com" and path.endswith("Ticker"):
            row = {"a": [str(self.rate)], "b": [str(self.rate)]}
            return {"error": [], "result": {"USDTZUSD": row, "USDCUSD": row}}
        if path == "/api/v3/exchangeInfo":
            return {
                "symbols": [
                    {"symbol": b + q, "baseAsset": b, "quoteAsset": q, "status": "TRADING"}
                    for b, q in self.listed("binance")
                ]
            }
        if path == "/api/v3/depth":
            return {"lastUpdateId": 100, "bids": [["99", "1"]], "asks": [["101", "2"]]}
        if path == "/api/v3/klines":
            start, end = int(query["startTime"]), int(query["endTime"])
            return [r for r in self.klines if start <= r[0] <= end]
        if path == "/api/v3/aggTrades":
            rows = [
                {"a": i + 1, "p": str(p), "q": str(s), "T": t, "m": side < 0}
                for i, (t, p, s, side) in enumerate(reversed(self.trades.get("binance", [])))
            ]
            return rows
        if path == "/api/v3/brokerage/market/products":
            return {
                "products": [
                    {"product_id": f"{b}-{q}", "base_currency_id": b, "quote_currency_id": q}
                    for b, q in self.listed("coinbase")
                ]
            }
        if path.endswith("/ticker") and host == "api.coinbase.com":
            return {
                "trades": [
                    {
                        "trade_id": str(t),
                        "price": str(p),
                        "size": str(s),
                        "side": "SELL" if side > 0 else "BUY",
                        "time": time.strftime("%Y-%m-%dT%H:%M:%S", time.gmtime(t // 1000))
                        + f".{t % 1000:03d}Z",
                    }
                    for t, p, s, side in self.trades.get("coinbase", [])
                ]
            }
        if path == "/0/public/AssetPairs":
            return {
                "error": [],
                "result": {
                    f"{b}{q}": {"wsname": f"{b}/{q}", "altname": f"{b}{q}", "status": "online"}
                    for b, q in self.listed("kraken")
                },
            }
        if path == "/0/public/Trades":
            return {"error": [], "result": {"XBTUSD": [], "last": query["since"]}}
        if path == "/api/v5/public/instruments":
            return {
                "data": [
                    {"instId": f"{b}-{q}", "baseCcy": b, "quoteCcy": q, "state": "live"}
                    for b, q in self.listed("okx")
                ]
            }
        if path == "/api/v5/market/history-trades":
            return {"data": []}
        if path == "/v5/market/instruments-info":
            return {
                "result": {
                    "list": [
                        {"symbol": b + q, "baseCoin": b, "quoteCoin": q, "status": "Trading"}
                        for b, q in self.listed("bybit")
                    ]
                }
            }
        if path == "/v5/market/recent-trade":
            return {"result": {"list": []}}
        if path == "/api/v2/markets/":
            return [
                {
                    "market_symbol": (b + q).lower(),
                    "base_currency": b,
                    "counter_currency": q,
                    "trading": "Enabled",
                    "market_type": "SPOT",
                }
                for b, q in self.listed("bitstamp")
            ]
        if path.startswith("/api/v2/transactions/"):
            return []
        raise AssertionError(f"unexpected request {host}{path}")


def bitstamp_book(bids: list[tuple[float, float]], asks: list[tuple[float, float]]) -> Any:
    return {
        "event": "data",
        "channel": "order_book_btcusd",
        "data": {
            "bids": [[str(p), str(s)] for p, s in bids],
            "asks": [[str(p), str(s)] for p, s in asks],
        },
    }


def bitstamp_trade(ident: int, price: float, size: float, side: int, ms: int) -> Any:
    return {
        "event": "trade",
        "channel": "live_trades_btcusd",
        "data": {
            "id": ident,
            "price_str": str(price),
            "amount_str": str(size),
            "type": 0 if side > 0 else 1,
            "microtimestamp": str(ms * 1000),
        },
    }


def okx_book(
    bids: list[tuple[float, float]],
    asks: list[tuple[float, float]],
    seq: int,
    prev: int = -1,
    action: str = "snapshot",
) -> Any:
    return {
        "arg": {"channel": "books"},
        "action": action,
        "data": [
            {
                "bids": [[str(p), str(s)] for p, s in bids],
                "asks": [[str(p), str(s)] for p, s in asks],
                "seqId": seq,
                "prevSeqId": prev,
            }
        ],
    }
