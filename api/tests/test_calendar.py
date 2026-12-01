"""Calendar API: earnings and ex-dividend dates from stored fundamentals, scoped and windowed."""

from collections.abc import Iterator
from datetime import UTC, datetime, timedelta
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from sqlalchemy.orm import Session
from test_screener_routes import ScreenProvider, make_client, session_of

from tickerglass_api.models import ScreenerFundamental
from tickerglass_api.services.screener import universe as uv

URL = "/api/calendar"


def _ts(days: float) -> int:
    return int((datetime.now(UTC) + timedelta(days=days)).timestamp())


@pytest.fixture
def symbols() -> list[str]:
    return uv.class_symbols("stocks")[:5]


@pytest.fixture
def client(tmp_path: Path, symbols: list[str]) -> Iterator[TestClient]:
    with make_client(tmp_path, ScreenProvider()) as c:
        with session_of(c) as s:
            seed(s, symbols)
        items = [{"type": "symbol", "symbol": symbols[0].lower()}]
        assert c.post("/api/watchlists", json={"name": "w", "items": items}).status_code == 201
        yield c


def seed(s: Session, sym: list[str]) -> None:
    a, b, c, d, e = sym
    rows = [
        (a, 3, 1e9, None, None),  # earnings in 3 days
        (b, 3, 5e9, 10, 2.5),  # earnings (bigger cap, sorts first) and ex-div in 10 days
        (c, 200, None, None, None),  # beyond the window
        (d, -5, None, None, None),  # long past
        (e, None, None, None, None),
    ]
    for symbol, earn, mcap, exdiv, yld in rows:
        s.merge(
            ScreenerFundamental(
                symbol=symbol,
                provider="demo",
                mcap=mcap,
                next_earnings_ts=_ts(earn) if earn is not None else None,
                ex_dividend_ts=_ts(exdiv) if exdiv is not None else None,
                div_yield_pct=yld,
            )
        )
    s.commit()


def test_class_scope_windowed_and_sorted(client: TestClient, symbols: list[str]) -> None:
    body = client.get(URL, params={"scope": "stocks", "days": 30}).json()
    got = [(i["symbol"], i["kind"]) for i in body["items"]]
    a, b = symbols[0], symbols[1]
    assert got == [(b, "earnings"), (a, "earnings"), (b, "dividend")]
    div = body["items"][2]
    assert div["yieldPct"] == 2.5 and body["scope"] == "stocks"


def test_kinds_filter(client: TestClient, symbols: list[str]) -> None:
    body = client.get(URL, params={"scope": "stocks", "kinds": "dividend"}).json()
    assert [i["kind"] for i in body["items"]] == ["dividend"]


def test_days_window_excludes_later(client: TestClient) -> None:
    body = client.get(URL, params={"scope": "stocks", "days": 5}).json()
    assert {i["kind"] for i in body["items"]} == {"earnings"}


def test_watchlists_scope_uses_user_symbols(client: TestClient, symbols: list[str]) -> None:
    body = client.get(URL).json()  # default scope
    assert body["scope"] == "watchlists"
    assert [i["symbol"] for i in body["items"]] == [symbols[0]]


def test_bad_scope_is_422(client: TestClient) -> None:
    assert client.get(URL, params={"scope": "nope"}).status_code == 422
