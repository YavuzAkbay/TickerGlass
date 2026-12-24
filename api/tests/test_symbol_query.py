from pathlib import Path
from typing import Any

import pytest
from sqlalchemy import Engine

from tickerglass_api.db import make_engine, run_migrations
from tickerglass_api.providers.base import UpstreamUnavailable
from tickerglass_api.services.symbol_query import candidates, stands_in_for_spot
from tickerglass_api.services.symbols import NOT_SPOT, SymbolService


@pytest.mark.parametrize(
    ("query", "expected"),
    [
        ("btcusd", ["BTC-USD"]),
        (" BTC/USD ", ["BTC-USD"]),
        ("btc usd", ["BTC-USD"]),
        ("xbtusd", ["BTC-USD"]),
        ("ethusdt", ["ETH-USDT", "ETH-USD"]),
        ("ethbtc", ["ETH-BTC"]),
        ("dogeusd", ["DOGE-USD"]),
        ("eurusd", ["EURUSD=X"]),
        ("usd try", ["USDTRY=X"]),
        ("bitcoin", ["BTC-USD"]),
        ("S&P 500", ["^GSPC"]),
        ("brk.b", ["BRK-B"]),
        ("xauusd", ["GC=F"]),
        ("XAU/USD", ["GC=F"]),
        ("XAUUSD=X", ["GC=F"]),
        ("xaueur", ["GC=F"]),
        ("spot gold", ["GC=F"]),
        ("gold spot", ["GC=F"]),
        ("gold futures", ["GC=F"]),
        ("Goldpreis", ["GC=F"]),
        ("GC1!", ["GC=F"]),
        ("Silber", ["SI=F"]),
        ("Öl", ["CL=F"]),
        ("rohöl", ["CL=F"]),
        ("crude oil", ["CL=F"]),
        ("copper", ["HG=F"]),
        ("GC=F", []),
        ("xau", []),
        ("goldman", []),
        ("gold etf", []),
        ("BTC-USD", []),
        ("AAPL", []),
        ("apple", []),
        ("shop.to", []),
        ("class a", []),
        ("usdusd", []),
    ],
)
def test_candidates(query: str, expected: list[str]) -> None:
    assert candidates(query) == expected


@pytest.mark.parametrize(
    ("query", "spot"),
    [("xauusd", True), ("spot gold", True), ("gold cfd", True), ("gold", False),
     ("gold futures", False), ("eurusd", False)],
)  # fmt: skip
def test_stands_in_for_spot(query: str, spot: bool) -> None:
    assert stands_in_for_spot(query) is spot


class TableProvider:
    def __init__(self, answers: dict[str, list[str]]) -> None:
        self.answers = answers
        self.calls: list[str] = []
        self.failing: set[str] = set()

    def search(self, query: str, limit: int) -> list[dict[str, Any]]:
        self.calls.append(query)
        if query in self.failing:
            raise UpstreamUnavailable("offline")
        return [{"symbol": s} for s in self.answers.get(query, [])][:limit]


@pytest.fixture
def engine(tmp_path: Path) -> Engine:
    url = f"sqlite:///{tmp_path}/s.db"
    run_migrations(url)
    return make_engine(url)


def found(engine: Engine, provider: TableProvider, query: str, limit: int = 10) -> list[str]:
    svc = SymbolService(engine, provider)  # type: ignore[arg-type]
    return [r["symbol"] for r in svc.search(query, limit)]


def test_search_adds_confirmed_guess(engine: Engine) -> None:
    provider = TableProvider({"BTC-USD": ["BTC-USD", "XBTC-USD"]})
    assert found(engine, provider, "btcusd") == ["BTC-USD"]


def test_search_moves_guess_ahead_without_second_call(engine: Engine) -> None:
    provider = TableProvider({"bitcoin": ["IBIT", "BTC-USD"]})
    assert found(engine, provider, "bitcoin") == ["BTC-USD", "IBIT"]
    assert provider.calls == ["bitcoin"]


def test_search_keeps_exact_ticker_first(engine: Engine) -> None:
    provider = TableProvider({"gold": ["GDX", "GOLD"], "GC=F": ["GC=F"]})
    assert found(engine, provider, "gold") == ["GOLD", "GC=F", "GDX"]
    assert found(engine, provider, "gold", 2) == ["GOLD", "GC=F"]


def test_search_falls_back_to_next_guess(engine: Engine) -> None:
    provider = TableProvider({"ETH-USD": ["ETH-USD"]})
    assert found(engine, provider, "ethusdt") == ["ETH-USD"]


def test_search_never_invents_a_symbol(engine: Engine) -> None:
    provider = TableProvider({"BTC-USD": ["XBTC-USD"]})
    assert found(engine, provider, "btcusd") == []


def test_search_survives_a_failing_confirmation(engine: Engine) -> None:
    provider = TableProvider({"btcusd": ["ABC"]})
    provider.failing = {"BTC-USD"}
    assert found(engine, provider, "btcusd") == ["ABC"]


def test_search_says_a_future_is_not_the_spot_price(engine: Engine) -> None:
    provider = TableProvider({"GC=F": ["GC=F", "MGC=F"], "gold spot": ["X.SG"]})
    svc = SymbolService(engine, provider)  # type: ignore[arg-type]
    rows = svc.search("gold spot", 10)
    assert [r["symbol"] for r in rows] == ["GC=F", "X.SG"]
    assert rows[0]["name"] == f"GC=F{NOT_SPOT}"
    # The cached row keeps its own name.
    assert "name" not in svc.search("gold futures", 10)[0]
