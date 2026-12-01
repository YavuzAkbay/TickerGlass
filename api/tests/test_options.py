"""Option chains: summary math, the demo provider's chain and the Yahoo mapping."""

import math
from datetime import UTC, datetime
from typing import Any

import pandas as pd
import pytest
import yfinance as yf

from tickerglass_api.providers.base import SymbolNotFound
from tickerglass_api.providers.demo import DemoProvider
from tickerglass_api.providers.yahoo import YahooProvider
from tickerglass_api.services.options import summarize

NOW = datetime(2026, 12, 1, 21, 0, tzinfo=UTC)


def contract(strike: float, **kw: Any) -> dict[str, Any]:
    return {"strike": strike, "bid": None, "ask": None, "last": None, "iv": None, **kw}


def test_summary_expected_move_from_atm_iv() -> None:
    chain = {
        "spot": 101.0,
        "expiry": "2026-12-31",  # 30 days after NOW
        "calls": [contract(100, iv=0.30, volume=300, openInterest=1000, bid=3.0, ask=3.4),
                  contract(110, iv=0.28, volume=100, openInterest=500)],
        "puts": [contract(100, iv=0.34, volume=450, openInterest=1500, bid=2.0, ask=2.2),
                 contract(110, iv=0.40, volume=50, openInterest=100)],
    }  # fmt: skip
    s = summarize(chain, NOW)
    assert s["daysToExpiry"] == pytest.approx(30.0)
    assert s["atmStrike"] == 100
    assert s["atmIv"] == pytest.approx(0.32)
    move = 101 * 0.32 * math.sqrt(30 / 365)
    assert s["expectedMove"] == pytest.approx(move, abs=1e-3)
    assert s["upper"] == pytest.approx(101 + move, abs=1e-3)
    assert s["lower"] == pytest.approx(101 - move, abs=1e-3)
    assert s["straddle"] == pytest.approx(3.2 + 2.1)
    assert s["putCallVolume"] == pytest.approx(500 / 400, abs=1e-4)
    assert s["putCallOi"] == pytest.approx(1600 / 1500, abs=1e-4)


def test_summary_ignores_dead_iv_and_handles_gaps() -> None:
    chain = {
        "spot": 50.0,
        "expiry": "2026-12-01",  # expires today at 21:00 UTC: floor of a quarter day
        "calls": [contract(50, iv=1e-5, volume=0)],
        "puts": [contract(50, iv=0.5, volume=0)],
    }
    s = summarize(chain, datetime(2026, 12, 1, 20, 0, tzinfo=UTC))
    assert s["atmIv"] == 0.5  # the placeholder IV of the call is not averaged in
    assert s["putCallVolume"] is None  # no call volume
    assert s["straddle"] is None  # no quotes
    assert s["expectedMove"] == pytest.approx(50 * 0.5 * math.sqrt(0.25 / 365), abs=1e-3)
    empty = summarize({"spot": None, "expiry": "2026-12-31", "calls": [], "puts": []}, NOW)
    assert empty["atmIv"] is None and empty["expectedMove"] is None


def test_demo_chain_has_a_smile_and_consistent_flags() -> None:
    chain = DemoProvider().options("AAPL", None)
    assert chain["expiry"] == chain["expiries"][0] and len(chain["expiries"]) >= 6
    spot = chain["spot"]
    calls, puts = chain["calls"], chain["puts"]
    assert [c["strike"] for c in calls] == sorted(c["strike"] for c in calls)
    assert all(c["itm"] == (c["strike"] < spot) for c in calls)
    assert all(p["itm"] == (p["strike"] > spot) for p in puts)
    ivs = [c["iv"] for c in calls]
    assert max(ivs[0], ivs[-1]) > min(ivs)  # wings above the middle
    prices = [c["last"] for c in calls]
    assert prices == sorted(prices, reverse=True)  # calls get cheaper with the strike
    later = DemoProvider().options("AAPL", chain["expiries"][-1])
    assert later["expiry"] == chain["expiries"][-1]
    fallback = DemoProvider().options("AAPL", "1999-01-01")
    assert fallback["expiry"] == chain["expiries"][0]


class _Chain:
    def __init__(self) -> None:
        cols = ["contractSymbol", "strike", "lastPrice", "bid", "ask", "change", "volume",
                "openInterest", "impliedVolatility", "inTheMoney"]  # fmt: skip
        self.calls = pd.DataFrame(
            [["AAPL261231C00110000", 110.0, 1.0, 0.9, 1.1, 0.1, float("nan"), 50.0, 0.3, False],
             ["AAPL261231C00100000", 100.0, 5.0, 4.9, 5.1, -0.2, 12.0, 80.0, 0.25, True]],
            columns=cols,
        )  # fmt: skip
        self.puts = pd.DataFrame(columns=cols)
        self.underlying = {"regularMarketPrice": 104.5, "currency": "USD"}


class _Ticker:
    options: tuple[str, ...] = ("2026-12-31", "2027-01-15")
    asked: list[str] = []

    def __init__(self, symbol: str) -> None:
        self.symbol = symbol

    def option_chain(self, expiry: str) -> _Chain:
        _Ticker.asked.append(expiry)
        return _Chain()


def test_yahoo_maps_the_chain(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(yf, "Ticker", _Ticker)
    out = YahooProvider(min_interval=0, retries=1).options("aapl", "2027-01-15")
    assert out["symbol"] == "AAPL" and out["spot"] == 104.5 and out["currency"] == "USD"
    assert out["expiries"] == ["2026-12-31", "2027-01-15"] and out["expiry"] == "2027-01-15"
    assert [c["strike"] for c in out["calls"]] == [100.0, 110.0]  # sorted by strike
    call = out["calls"][0]
    assert call["volume"] == 12 and call["openInterest"] == 80 and call["iv"] == 0.25
    assert call["itm"] is True and out["calls"][1]["volume"] is None
    assert out["puts"] == []
    # An expiry that is not listed falls back to the nearest.
    assert YahooProvider(min_interval=0, retries=1).options("AAPL", "2030-01-01")["expiry"] == (
        "2026-12-31"
    )


def test_yahoo_without_listed_options_is_not_found(monkeypatch: pytest.MonkeyPatch) -> None:
    class Bare(_Ticker):
        options = ()

    monkeypatch.setattr(yf, "Ticker", Bare)
    with pytest.raises(SymbolNotFound):
        YahooProvider(min_interval=0, retries=1).options("ZZZZ", None)
