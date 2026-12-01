"""Peers API: same industry (else sector), nearest market cap first, database only."""

from collections.abc import Iterator
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from sqlalchemy.orm import Session
from test_screener_routes import ScreenProvider, make_client, session_of

from tickerglass_api.models import ScreenerFundamental, ScreenerSnapshot
from tickerglass_api.services.screener import universe as uv

URL = "/api/peers"


@pytest.fixture
def symbols() -> list[str]:
    return uv.class_symbols("stocks")[:7]


@pytest.fixture
def client(tmp_path: Path, symbols: list[str]) -> Iterator[TestClient]:
    with make_client(tmp_path, ScreenProvider()) as c:
        with session_of(c) as s:
            seed(s, symbols)
        yield c


def seed(s: Session, sym: list[str]) -> None:
    # me (cap 100), a (90), b (150), c (1000) share the industry; d (50) only the sector;
    # e has another sector.
    me, a, b, c, d, e, f = sym
    rows = [
        (me, "Tech", "Software", 100e9, 30.0),
        (a, "Tech", "Software", 90e9, 25.0),
        (b, "Tech", "Software", 150e9, 40.0),
        (c, "Tech", "Software", 1000e9, 35.0),
        (d, "Tech", "Hardware", 50e9, 15.0),
        (e, "Energy", "Oil", 100e9, 10.0),
        (f, None, None, 100e9, 12.0),
    ]
    for symbol, sector, industry, mcap, pe in rows:
        s.merge(
            ScreenerFundamental(
                symbol=symbol, provider="demo", sector=sector, industry=industry, mcap=mcap, pe=pe
            )
        )
    s.flush()
    s.merge(ScreenerSnapshot(**snap(a)))
    s.commit()


def snap(symbol: str) -> dict[str, object]:
    from datetime import UTC, date, datetime

    return {
        "symbol": symbol,
        "provider": "demo",
        "as_of_date": date(2026, 11, 5),
        "bar_ts": 0,
        "computed_at": datetime.now(UTC),
        "bars_count": 300,
        "perf_1y": 12.5,
        "chg1d_pct": -1.5,
    }


def test_industry_peers_nearest_cap_first(client: TestClient, symbols: list[str]) -> None:
    me, a, b, c = symbols[:4]
    body = client.get(f"{URL}/{me}").json()
    assert (
        body["basis"] == "industry" and body["sector"] == "Tech" and body["industry"] == "Software"
    )
    assert [r["symbol"] for r in body["rows"]] == [me, a, b, c]
    assert body["rows"][0]["self"] is True and body["rows"][1]["self"] is False
    first = body["rows"][1]
    assert first["perf1y"] == 12.5 and first["chg1d"] == -1.5 and first["pe"] == 25.0


def test_small_industry_falls_back_to_sector(client: TestClient, symbols: list[str]) -> None:
    d = symbols[4]  # alone in its industry
    body = client.get(f"{URL}/{d}").json()
    assert body["basis"] == "sector"
    assert {r["symbol"] for r in body["rows"]} == set(symbols[:5])  # not the Energy stock


def test_limit_caps_the_peers(client: TestClient, symbols: list[str]) -> None:
    body = client.get(f"{URL}/{symbols[0]}", params={"limit": 1}).json()
    assert len(body["rows"]) == 2  # self + one


def test_symbol_without_sector_or_unknown_is_empty(client: TestClient, symbols: list[str]) -> None:
    for sym in (symbols[6], "NOPE"):
        body = client.get(f"{URL}/{sym}").json()
        assert body["basis"] is None and body["rows"] == []
