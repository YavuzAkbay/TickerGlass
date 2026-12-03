"""Option chains: summary math, the demo provider's chain and the Yahoo mapping."""

import math
from datetime import UTC, date, datetime, timedelta
from typing import Any

import pandas as pd
import pytest
import yfinance as yf

from tickerglass_api.providers.base import SymbolNotFound
from tickerglass_api.providers.demo import DemoProvider
from tickerglass_api.providers.yahoo import YahooProvider
from tickerglass_api.services.options import select_expiries, summarize, term_structure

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


def days_out(n: int) -> str:
    return (NOW.date() + timedelta(days=n)).isoformat()


def test_select_expiries_horizon_minimum_and_past() -> None:
    expiries = [days_out(n) for n in (-3, 0, 2, 9, 30, 31, 90)]
    # Expired ones (today 21:00 UTC is "now", so not after it) are dropped; 30 days is in.
    assert select_expiries(expiries, NOW, 30, 12) == [days_out(2), days_out(9), days_out(30)]
    assert select_expiries(expiries, NOW, 1, 12) == [days_out(2)]  # nearest even past the horizon
    assert select_expiries([days_out(n) for n in (-3, 0)], NOW, 30, 12) == []
    assert select_expiries(["junk", days_out(5)], NOW, 30, 12) == [days_out(5)]
    # Today's expiry still counts before 21:00 UTC.
    assert select_expiries([days_out(0)], datetime(2026, 12, 1, 15, 0, tzinfo=UTC), 30, 12) == [
        days_out(0)
    ]


@pytest.mark.parametrize("cap", [3, 5, 8, 12])
def test_select_expiries_thins_to_the_cap_keeping_both_ends(cap: int) -> None:
    expiries = [days_out(n) for n in (*range(1, 15), 20, 28, 35, 49, 63, 91, 120, 180, 250, 365)]
    out = select_expiries(expiries, NOW, 400, cap)
    assert len(out) == len(set(out)) == cap
    assert out == sorted(out)
    assert out[-1] == expiries[-1]
    near = min(4, cap - 1)
    assert out[:near] == expiries[:near]
    if cap == 12:  # the middle is spread over the span, not bunched at the near end
        gaps = [
            (date.fromisoformat(b) - date.fromisoformat(a)).days
            for a, b in zip(out[3:], out[4:], strict=False)
        ]
        assert max(gaps) <= 120
    assert select_expiries(expiries, NOW, 400, 99) == expiries


def test_term_structure_matches_summarize_and_skips_dead_iv() -> None:
    def chain(expiry: str, iv: float | None) -> dict[str, Any]:
        return {
            "spot": 101.0,
            "expiry": expiry,
            "calls": [contract(100, iv=iv)],
            "puts": [contract(100, iv=iv)],
        }

    chains = [chain(days_out(30), 0.32), chain(days_out(7), 0.4), chain(days_out(14), None)]
    points, skipped = term_structure(chains, NOW)
    assert [p["expiry"] for p in points] == [days_out(7), days_out(30)]
    assert skipped == [days_out(14)]
    for point, source in zip(points, [chains[1], chains[0]], strict=True):
        s = summarize(source, NOW)
        assert point["t"] == int(
            datetime.fromisoformat(point["expiry"] + "T21:00:00+00:00").timestamp()
        )
        for key in ("daysToExpiry", "atmIv", "expectedMove", "expectedMovePct", "upper", "lower"):
            assert point[key] == s[key]
        assert set(point) == {"expiry", "t", "daysToExpiry", "atmIv", "expectedMove",
                              "expectedMovePct", "upper", "lower"}  # fmt: skip
    assert points[1]["expectedMove"] == pytest.approx(101 * 0.32 * math.sqrt(30 / 365), abs=1e-3)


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


def test_term_structure_keeps_one_point_per_expiry() -> None:
    def chain(expiry: str, iv: float) -> dict[str, Any]:
        return {
            "spot": 101.0,
            "expiry": expiry,
            "calls": [contract(100, iv=iv)],
            "puts": [contract(100, iv=iv)],
        }

    points, skipped = term_structure([chain(days_out(7), 0.4), chain(days_out(7), 0.9)], NOW)
    assert [(p["expiry"], p["atmIv"]) for p in points] == [(days_out(7), 0.4)]
    assert skipped == []
