"""Breadth series (`BREADTH:` symbols, docs/breadth.md) through the market routes: bars,
quotes, symbol info, search, `/api/breadth/universes`, and never asking the provider."""

from collections.abc import Callable, Iterator
from datetime import UTC, date, datetime, timedelta
from pathlib import Path
from typing import Any

import pandas as pd
import pytest
from fastapi.testclient import TestClient

from tickerglass_api.app import create_app
from tickerglass_api.breadthns import (
    breadth_symbol,
    is_breadth,
    is_breadth_symbol,
    parse_breadth,
)
from tickerglass_api.providers.base import UpstreamUnavailable
from tickerglass_api.providers.demo import DemoProvider
from tickerglass_api.services.breadth.compute import DayCounts
from tickerglass_api.services.market import MarketService
from tickerglass_api.settings import Settings

#: Monday: 14 weekday sessions follow.
FIRST = date(2026, 1, 5)
SESSIONS = [
    FIRST + timedelta(days=i) for i in range(21) if (FIRST + timedelta(days=i)).weekday() < 5
]
SP = "BREADTH:SP500.ABOVE50"


def midnight(day: date) -> int:
    return int(datetime(day.year, day.month, day.day, tzinfo=UTC).timestamp())


def counts(i: int, day: date) -> DayCounts:
    """Session `i`: 100 members, i advancing, 10 declining; i % 50 % above the 50-day MA of 50."""
    return DayCounts(
        day=day,
        members=100,
        adv=i,
        dec=10,
        unch=100 - i - 10,
        above20=i,
        above50=i,
        above200=0,
        n20=100,
        n50=50,
        n200=0,
        highs=i,
        lows=1,
        n52=100,
    )


class StrictProvider(DemoProvider):
    """The demo provider, failing any call that names a breadth symbol."""

    def __init__(self) -> None:
        super().__init__()
        self.leaks: list[tuple[str, Any]] = []
        self.calls: list[str] = []
        self.down = False

    def _check(self, method: str, *values: Any) -> None:
        self.calls.append(method)
        if any("BREADTH:" in str(v).upper() for v in values):
            self.leaks.append((method, values))
            raise AssertionError(f"{method} called with a breadth symbol: {values}")

    def history(self, symbol: str, *args: Any, **kw: Any) -> pd.DataFrame:
        self._check("history", symbol)
        return super().history(symbol, *args, **kw)

    def symbol_info(self, symbol: str) -> dict[str, Any]:
        self._check("symbol_info", symbol)
        return super().symbol_info(symbol)

    def search(self, query: str, limit: int) -> list[dict[str, Any]]:
        self._check("search", query)
        if self.down:
            raise UpstreamUnavailable("down")
        return super().search(query, limit)

    def quotes(self, symbols: list[str]) -> list[dict[str, Any]]:
        self._check("quotes", *symbols)
        return super().quotes(symbols)

    def extended_quotes(self, symbols: list[str]) -> list[dict[str, Any]]:
        self._check("extended_quotes", *symbols)
        return super().extended_quotes(symbols)

    def events(self, symbol: str) -> dict[str, Any]:
        self._check("events", symbol)
        return super().events(symbol)

    def options(self, symbol: str, expiry: str | None) -> dict[str, Any]:
        self._check("options", symbol)
        return super().options(symbol, expiry)

    def news(self, symbol: str, limit: int) -> list[dict[str, Any]]:
        self._check("news", symbol)
        return [{"id": symbol, "title": "Headline", "url": "https://example.com", "time": 1}]

    def fundamentals(self, symbol: str) -> dict[str, Any]:
        self._check("fundamentals", symbol)
        return super().fundamentals(symbol)


@pytest.fixture
def provider() -> Iterator[StrictProvider]:
    prov = StrictProvider()
    yield prov
    assert prov.leaks == []


@pytest.fixture
def make_app(tmp_path: Path, provider: StrictProvider) -> Iterator[Callable[..., TestClient]]:
    clients: list[TestClient] = []

    def make(**settings: Any) -> TestClient:
        app = create_app(
            provider=provider,
            database_url=f"sqlite:///{tmp_path}/b{len(clients)}.db",
            settings_override=Settings(_env_file=None, **settings),  # type: ignore[call-arg]
        )
        client = TestClient(app)
        client.__enter__()
        clients.append(client)
        return client

    yield make
    for client in clients:
        client.__exit__(None, None, None)


@pytest.fixture
def api(make_app: Callable[..., TestClient]) -> TestClient:
    client = make_app()
    state = client.app.state  # type: ignore[attr-defined]
    now = datetime(2026, 2, 1, tzinfo=UTC)
    state.breadth_store.write("SP500", [counts(i + 1, d) for i, d in enumerate(SESSIONS)], now)
    state.breadth_store.write("STOCKS", [counts(5, SESSIONS[-1])], now)
    # The bundled `sp500` list names the universe.
    return client


def bars(client: TestClient, symbol: str = SP, **params: Any) -> dict[str, Any]:
    res = client.get("/api/bars", params={"symbol": symbol, **params})
    assert res.status_code == 200, res.text
    out: dict[str, Any] = res.json()
    return out


# ------------------------------------------------------------------ namespace


def test_namespace() -> None:
    assert is_breadth("breadth:sp500.above50") and is_breadth(" BREADTH:whatever")
    assert not is_breadth("LOCAL:X") and not is_breadth("AAPL")
    assert parse_breadth("breadth:sp500.above50") == ("SP500", "ABOVE50")
    assert parse_breadth("BREADTH:SP500") is None
    assert parse_breadth("BREADTH:SP-500.ABOVE50") is None
    assert parse_breadth("BREADTH:" + "A" * 30 + ".MCO") is None
    assert is_breadth_symbol(SP) and not is_breadth_symbol(SP.lower())
    assert breadth_symbol("NDX100", "MCO") == "BREADTH:NDX100.MCO"


# ------------------------------------------------------------------ bars


def test_daily_bars_are_the_metric_values(api: TestClient) -> None:
    out = bars(api)
    assert out["t"] == [midnight(d) for d in SESSIONS]
    assert out["c"] == [2.0 * (i + 1) for i in range(len(SESSIONS))]  # i of 50, in percent
    assert out["o"] == out["h"] == out["l"] == out["c"]
    assert set(out["v"]) == {0}
    assert out["interval"] == "1d" and out["prepost"] is False
    # Names are not case sensitive; the answer carries the upper-case symbol.
    assert bars(api, symbol=SP.lower())["symbol"] == SP

    assert bars(api, symbol="BREADTH:SP500.ADV")["c"] == [
        float(i + 1) for i in range(len(SESSIONS))
    ]
    assert bars(api, symbol="BREADTH:SP500.NHNL")["c"][:2] == [0.0, 1.0]  # highs 1,2 minus 1 low
    assert bars(api, symbol="BREADTH:SP500.NETADV")["c"][0] == -9.0
    line = bars(api, symbol="BREADTH:SP500.ADLINE")["c"]
    assert line[0] == -9.0 and line[1] == -17.0
    # No 200-day denominator anywhere: an empty series, not an error.
    assert bars(api, symbol="BREADTH:SP500.ABOVE200")["t"] == []
    # 39 sessions are needed for the McClellan oscillator: only 15 stored here.
    assert bars(api, symbol="BREADTH:SP500.MCO")["t"] == []


def test_bars_page_and_are_never_cached(api: TestClient) -> None:
    page = bars(api, limit=4)
    assert page["c"] == [2.0 * i for i in range(len(SESSIONS) - 3, len(SESSIONS) + 1)]
    assert page["hasMore"] is True
    older = bars(api, limit=100, to=page["t"][0])
    assert older["hasMore"] is False and len(older["t"]) == len(SESSIONS) - 4
    ranged = bars(api, **{"from": midnight(SESSIONS[2]), "to": midnight(SESSIONS[4])})
    assert ranged["t"] == [midnight(SESSIONS[2]), midnight(SESSIONS[3])]
    res = api.get("/api/bars", params={"symbol": SP, "to": midnight(SESSIONS[3])})
    assert res.headers["cache-control"] == "private, no-cache"


def test_longer_intervals_are_resampled_and_intraday_is_empty(api: TestClient) -> None:
    weekly = bars(api, interval="1wk")
    # 15 sessions over three weeks, stamped at each Monday.
    assert weekly["t"] == [midnight(FIRST + timedelta(days=7 * k)) for k in range(3)]
    assert weekly["o"][0] == 2.0 and weekly["c"][0] == 10.0
    assert weekly["h"][0] == 10.0 and weekly["l"][0] == 2.0
    monthly = bars(api, interval="1mo")
    assert monthly["t"] == [midnight(date(2026, 1, 1))]
    assert monthly["c"] == [2.0 * len(SESSIONS)]
    for interval in ("1m", "5m", "1h", "90m"):
        assert bars(api, interval=interval)["t"] == []
    # Like every other series, prepost has no effect.
    assert bars(api, prepost="true")["prepost"] is False


def test_unknown_series_are_not_found(api: TestClient) -> None:
    for symbol in (
        "BREADTH:NOPE.ABOVE50",  # unknown universe
        "BREADTH:SP500.NOPE",  # unknown metric
        "BREADTH:SP500",  # malformed
        "BREADTH:",
        "BREADTH:SP500.ABOVE50.X",
    ):
        res = api.get("/api/bars", params={"symbol": symbol})
        assert res.status_code == 404, symbol
        assert api.get(f"/api/symbols/{symbol}").status_code == 404, symbol
    assert api.get("/api/quotes", params={"symbols": "BREADTH:NOPE.ADV"}).json() == []


# ------------------------------------------------------------------ symbol info, search, quotes


def test_symbol_info(api: TestClient) -> None:
    res = api.get(f"/api/symbols/{SP.lower()}")
    assert res.headers["cache-control"] == "private, no-cache"
    assert res.json() == {
        "symbol": SP,
        "name": "S&P 500 · % above 50-day MA",
        "exchange": "BREADTH",
        "exchangeName": "Market breadth",
        "type": "index",
        "currency": "",
        "timezone": "UTC",
        "session": None,
        "priceHint": 2,
        "minTick": 0.01,
        "hasIntraday": False,
    }
    info = api.get("/api/symbols/BREADTH:STOCKS.ADLINE").json()
    assert info["name"] == "All tracked stocks · Advance/decline line"
    assert (info["priceHint"], info["minTick"]) == (0, 1.0)


def test_search_lists_breadth_symbols(api: TestClient, provider: StrictProvider) -> None:
    res = api.get("/api/symbols/search", params={"q": "S&P"})
    assert res.headers["cache-control"] == "private, no-cache"
    provider.calls.clear()
    everything = api.get("/api/symbols/search", params={"q": "breadth:", "limit": 50}).json()
    assert len(everything) == 22 and all(r["exchange"] == "BREADTH" for r in everything)
    assert "search" not in provider.calls
    one = api.get("/api/symbols/search", params={"q": "breadth:sp500.mco"}).json()
    assert one == [
        {
            "symbol": "BREADTH:SP500.MCO",
            "name": "S&P 500 · McClellan oscillator",
            "exchange": "BREADTH",
            "type": "index",
            "typeDisplay": "Breadth",
        }
    ]
    # By name, and the provider's matches follow.
    named = api.get("/api/symbols/search", params={"q": "mcclellan"}).json()
    assert [r["symbol"] for r in named if r["exchange"] == "BREADTH"] == [
        "BREADTH:SP500.MCO",
        "BREADTH:STOCKS.MCO",
    ]
    provider.down = True
    rows = api.get("/api/symbols/search", params={"q": "oscillator"}).json()
    assert [r["symbol"] for r in rows] == ["BREADTH:SP500.MCO", "BREADTH:STOCKS.MCO"]


def test_quotes(api: TestClient, provider: StrictProvider) -> None:
    asked = f"{SP},AAPL,breadth:sp500.adv,BREADTH:NOPE.ADV"
    rows = api.get("/api/quotes", params={"symbols": asked}).json()
    assert [r["symbol"] for r in rows] == [SP, "AAPL", "BREADTH:SP500.ADV"]
    n = len(SESSIONS)
    assert rows[0] == {
        "symbol": SP,
        "last": 2.0 * n,
        "prevClose": 2.0 * (n - 1),
        "change": 2.0,
        "changePercent": 2.0 / (2.0 * (n - 1)) * 100,
        "volume": 0,
        "currency": "",
        "marketState": "CLOSED",
        "time": midnight(SESSIONS[-1]),
    }
    provider.calls.clear()
    assert len(api.get("/api/quotes", params={"symbols": SP}).json()) == 1
    assert provider.calls == []
    # A series with a single value has no previous close.
    one = api.get("/api/quotes", params={"symbols": "BREADTH:STOCKS.ADV"}).json()
    assert (one[0]["last"], one[0]["prevClose"], one[0]["change"]) == (5.0, None, None)


def test_market_service_without_a_store_omits_breadth_symbols() -> None:
    provider = StrictProvider()
    market = MarketService(provider)
    assert [q["symbol"] for q in market.quotes([SP, "AAPL"])] == ["AAPL"]
    assert market.extended_quotes([SP]) == []
    assert provider.leaks == []


def test_provider_features_are_unsupported(api: TestClient, provider: StrictProvider) -> None:
    for path in ("events", "options", "news", "fundamentals"):
        res = api.get(f"/api/{path}/{SP}")
        assert res.status_code == 501, path
        assert res.json()["code"] == "unsupported" and res.json()["feature"] == path
    provider.calls.clear()
    assert api.get("/api/quotes/extended", params={"symbols": SP}).json() == []
    assert api.get("/api/news", params={"symbols": SP}).json() == []
    assert provider.calls == []


def test_sparklines(api: TestClient) -> None:
    res = api.get("/api/sparklines", params={"symbols": f"{SP},AAPL", "limit": 3})
    assert res.json()[SP]["closes"] == [
        2.0 * k for k in range(len(SESSIONS) - 2, len(SESSIONS) + 1)
    ]
    assert res.headers["cache-control"] == "private, no-cache"


# ------------------------------------------------------------------ the rest of the app


def test_universes(api: TestClient) -> None:
    res = api.get("/api/breadth/universes")
    assert res.status_code == 200 and res.headers["cache-control"] == "private, no-cache"
    body = res.json()
    assert [m["metric"] for m in body["metrics"]][:3] == ["ABOVE20", "ABOVE50", "ABOVE200"]
    assert body["metrics"][1] == {"metric": "ABOVE50", "name": "% above 50-day MA"}
    sp, stocks = body["universes"]
    assert (sp["universe"], sp["name"]) == ("SP500", "S&P 500")
    assert (stocks["universe"], stocks["name"]) == ("STOCKS", "All tracked stocks")
    assert sp["from"] == SESSIONS[0].isoformat() and sp["to"] == SESSIONS[-1].isoformat()
    assert sp["days"] == len(SESSIONS) and sp["members"] == 100
    assert sp["latest"]["ABOVE50"] == 2.0 * len(SESSIONS)
    assert sp["latest"]["ABOVE200"] is None and sp["latest"]["MCO"] is None
    assert sp["symbols"]["MCO"] == "BREADTH:SP500.MCO"
    assert isinstance(sp["computedAt"], int)


def test_universes_is_empty_before_the_first_run(make_app: Callable[..., TestClient]) -> None:
    body = make_app().get("/api/breadth/universes").json()
    assert body["universes"] == [] and len(body["metrics"]) == 11


def test_live_accepts_breadth_symbols_without_polling(
    make_app: Callable[..., TestClient], provider: StrictProvider
) -> None:
    api = make_app(live_poll_after_s=0.01, live_poll_interval_s=0.01)
    with api.websocket_connect("/ws") as ws:
        ws.send_json({"op": "subscribe", "symbols": ["breadth:sp500.above50"]})
        while (frame := ws.receive_json())["type"] != "subscribed":
            pass
        assert frame["symbols"] == [SP]
        assert api.app.state.live_hub.symbol_count() == 0  # type: ignore[attr-defined]
        ws.send_json({"op": "unsubscribe", "symbols": [SP]})
        while ws.receive_json()["type"] != "subscribed":
            pass
        ws.send_json({"op": "subscribe", "symbols": ["BREADTH:A B"]})
        while ws.receive_json()["type"] != "error":
            pass


def test_watchlists_accept_but_screener_never_scans_them(api: TestClient) -> None:
    res = api.post(
        "/api/watchlists",
        json={
            "id": "wl-1",
            "name": "Mine",
            "items": [{"type": "symbol", "symbol": s} for s in ("breadth:sp500.above50", "AAPL")],
        },
    )
    assert res.status_code in (200, 201), res.text
    assert [i["symbol"] for i in res.json()["items"]] == [SP, "AAPL"]
    bad = {"id": "wl-2", "name": "Bad", "items": [{"type": "symbol", "symbol": "BREADTH:A B"}]}
    assert api.post("/api/watchlists", json=bad).status_code == 422
    state = api.app.state  # type: ignore[attr-defined]
    from tickerglass_api.services.screener.universe import tracked_symbols

    with state.sessionmaker(info={"all_owners": True}) as session:
        assert SP not in tracked_symbols(session, state.settings)
    scan = api.post("/api/screener/scan", json={"universe": {"kind": "symbols", "symbols": [SP]}})
    assert scan.status_code == 422, scan.text
