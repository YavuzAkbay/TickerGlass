import asyncio
import json
from collections.abc import Iterator
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

import pandas as pd
import pytest
import yfinance as yf
from fastapi.testclient import TestClient
from yfinance.exceptions import YFRateLimitError

from tickerglass_api.app import create_app
from tickerglass_api.live import Poller, market_poller
from tickerglass_api.providers.base import (
    BAR_COLUMNS,
    FILINGS_UNAVAILABLE,
    PartialQuotes,
    ProviderError,
    QuoteList,
    RateLimited,
    SymbolNotFound,
    UpstreamUnavailable,
)
from tickerglass_api.providers.demo import DemoProvider
from tickerglass_api.providers.guard import UpstreamGuard
from tickerglass_api.providers.yahoo import YahooProvider, _v7_to_quote
from tickerglass_api.services import market as market_service
from tickerglass_api.services.market import MarketService
from tickerglass_api.settings import Settings

KNOWN = {"AAPL", "MSFT"}
V7_FIXTURE = Path(__file__).parent / "fixtures" / "v7_quote_mixed.json"


def v7_rows() -> list[dict[str, Any]]:
    rows: list[dict[str, Any]] = json.loads(V7_FIXTURE.read_text())["quoteResponse"]["result"]
    return rows


class FakeProvider:
    def __init__(self) -> None:
        self.quote_calls: list[list[str]] = []
        self.news_calls = 0
        self.options_calls: list[tuple[str, str | None]] = []
        self.news_limits: list[int] = []
        self.extended_calls: list[list[str]] = []
        self.news_by_symbol: dict[str, list[dict[str, Any]]] | None = None
        self.news_fail: set[str] = set()

    def history(
        self,
        symbol: str,
        interval: str,
        start: datetime | None,
        end: datetime | None,
        prepost: bool,
    ) -> pd.DataFrame:
        return pd.DataFrame(columns=BAR_COLUMNS)

    def symbol_info(self, symbol: str) -> dict[str, Any]:
        raise SymbolNotFound(symbol)

    def search(self, query: str, limit: int) -> list[dict[str, Any]]:
        return []

    def quotes(self, symbols: list[str]) -> list[dict[str, Any]]:
        self.quote_calls.append(list(symbols))
        return [
            {
                "symbol": s,
                "last": 101.0,
                "prevClose": 100.0,
                "change": 1.0,
                "changePercent": 1.0,
                "volume": 5,
                "currency": "USD",
                "marketState": None,
                "time": 1_700_000_000,
            }
            for s in symbols
            if s in KNOWN
        ]

    def extended_quotes(self, symbols: list[str]) -> list[dict[str, Any]]:
        self.extended_calls.append(list(symbols))
        yahoo = YahooProvider()
        yahoo._v7_quote = lambda chunk: [r for r in v7_rows() if r["symbol"] in chunk]  # type: ignore[method-assign]
        return yahoo.extended_quotes(symbols)

    def events(self, symbol: str) -> dict[str, Any]:
        if symbol not in KNOWN:
            raise SymbolNotFound(symbol)
        return {
            "dividends": [{"t": 1, "amount": 0.25}],
            "splits": [{"t": 2, "ratio": 4.0}],
            "earnings": [{"t": 3, "epsEstimate": 1.0, "epsActual": None, "surprisePercent": None}],
        }

    def options(self, symbol: str, expiry: str | None) -> dict[str, Any]:
        if symbol not in KNOWN:
            raise SymbolNotFound(symbol)
        self.options_calls.append((symbol, expiry))
        chosen = expiry if expiry in ("2099-01-16", "2099-02-20") else "2099-01-16"
        row = {"bid": 1.0, "ask": 1.2, "iv": 0.3, "volume": 10, "openInterest": 100}
        return {
            "symbol": symbol,
            "spot": 100.0,
            "expiries": ["2099-01-16", "2099-02-20"],
            "expiry": chosen,
            "calls": [{"strike": 100.0, **row}],
            "puts": [{"strike": 100.0, **row}],
        }

    def news(self, symbol: str, limit: int) -> list[dict[str, Any]]:
        self.news_calls += 1
        self.news_limits.append(limit)
        if symbol in self.news_fail:
            raise ProviderError(f"boom {symbol}")
        if self.news_by_symbol is not None:
            return self.news_by_symbol.get(symbol, [])
        return [
            {
                "id": "n1",
                "title": "T",
                "publisher": "P",
                "url": "https://x",
                "time": 1,
                "summary": None,
                "thumbnail": None,
            }
        ]

    def fundamentals(self, symbol: str) -> dict[str, Any]:
        if symbol not in KNOWN:
            raise SymbolNotFound(symbol)
        stmt = {"periods": ["2025-09-30"], "rows": {"Revenue": [1.0], "Other": [None]}}
        quarterly_income = {
            "periods": ["2025-06-30", "2025-09-30"],
            "rows": {"Revenue": [1.0, 2.0]},
        }
        return {
            "info": {"marketCap": 10, "sector": "Tech"},
            "financials": {
                "income": stmt,
                "balance": stmt,
                "cashflow": stmt,
                "quarterly": {"income": quarterly_income, "balance": stmt, "cashflow": stmt},
            },
        }


@pytest.fixture
def fake() -> FakeProvider:
    return FakeProvider()


def test_v7_to_quote_carries_optional_extras() -> None:
    row = {
        "symbol": "X",
        "regularMarketPrice": 10.0,
        "regularMarketDayHigh": 11.5,
        "regularMarketDayLow": 9.5,
        "regularMarketOpen": 10.1,
        "fiftyTwoWeekHigh": 20.0,
        "fiftyTwoWeekLow": 5.0,
        "marketCap": 1.5e9,
        "averageDailyVolume3Month": 1_000_000,
        "averageDailyVolume10Day": 2_000_000,
        "trailingPE": 24.5,
        "forwardPE": 21.0,
        "epsTrailingTwelveMonths": 3.2,
    }
    q = _v7_to_quote(row)
    assert q is not None
    assert q["dayHigh"] == 11.5 and q["dayLow"] == 9.5 and q["open"] == 10.1
    assert q["fiftyTwoWeekHigh"] == 20.0 and q["fiftyTwoWeekLow"] == 5.0
    assert q["marketCap"] == 1.5e9 and q["averageVolume"] == 1_000_000
    assert q["trailingPE"] == 24.5 and q["forwardPE"] == 21.0 and q["eps"] == 3.2
    # The 10-day average is the fallback; non-finite or missing extras are omitted.
    q2 = _v7_to_quote(
        {
            "symbol": "Y",
            "averageDailyVolume10Day": 7,
            "marketCap": float("nan"),
            "regularMarketOpen": None,
        }
    )
    assert q2 is not None
    assert q2["averageVolume"] == 7
    assert "marketCap" not in q2 and "open" not in q2 and "dayHigh" not in q2
    assert "trailingPE" not in q2 and "forwardPE" not in q2 and "eps" not in q2


@pytest.fixture
def client(fake: FakeProvider, tmp_path: Path) -> Iterator[TestClient]:
    app = create_app(provider=fake, database_url=f"sqlite:///{tmp_path}/t.db")
    with TestClient(app) as c:
        yield c


def test_quotes_shape_and_unknown_omitted(client: TestClient) -> None:
    res = client.get("/api/quotes", params={"symbols": "aapl,NOPE,msft"})
    assert res.status_code == 200
    body = res.json()
    assert [q["symbol"] for q in body] == ["AAPL", "MSFT"]
    assert {"last", "prevClose", "change", "changePercent", "volume", "currency", "time"} <= set(
        body[0]
    )


def test_quotes_cache_hit(client: TestClient, fake: FakeProvider) -> None:
    client.get("/api/quotes", params={"symbols": "AAPL"})
    client.get("/api/quotes", params={"symbols": "AAPL,MSFT"})
    client.get("/api/quotes", params={"symbols": "AAPL,MSFT"})
    assert fake.quote_calls == [["AAPL"], ["MSFT"]]


def test_quotes_limits(client: TestClient) -> None:
    assert client.get("/api/quotes", params={"symbols": ","}).status_code == 422
    too_many = ",".join(f"S{i}" for i in range(101))
    assert client.get("/api/quotes", params={"symbols": too_many}).status_code == 422
    ok = ",".join(f"S{i}" for i in range(100))
    assert client.get("/api/quotes", params={"symbols": ok}).status_code == 200


def test_events(client: TestClient) -> None:
    res = client.get("/api/events/aapl")
    assert res.status_code == 200
    body = res.json()
    assert body["dividends"] == [{"t": 1, "amount": 0.25}]
    assert body["splits"] == [{"t": 2, "ratio": 4.0}]
    assert body["earnings"][0]["epsEstimate"] == 1.0


@pytest.mark.parametrize("route", ["events", "news", "fundamentals", "performance", "symbols"])
def test_path_symbols_are_stripped_and_validated(client: TestClient, route: str) -> None:
    url = f"/api/{route}/"
    plain = client.get(url + "AAPL")
    padded = client.get(url + "%20AAPL%20")
    assert padded.status_code == plain.status_code
    assert padded.json() == plain.json()
    for bad in ("AA%09PL", "A..B", "AAPL%3Fx", "A%5CB", "AA%0APL", "X" * 33, "%20%20"):
        assert client.get(url + bad).status_code == 422, (route, bad)
    # BTC/USD style symbols stay valid for the query-string routes.
    assert client.get("/api/bars", params={"symbol": "BTC/USD"}).status_code != 422


def test_options_chain_summary_and_cache(client: TestClient, fake: FakeProvider) -> None:
    res = client.get("/api/options/aapl")
    assert res.status_code == 200
    body = res.json()
    assert body["expiry"] == "2099-01-16" and body["expiries"] == ["2099-01-16", "2099-02-20"]
    assert body["summary"]["atmStrike"] == 100.0 and body["summary"]["atmIv"] == 0.3
    assert body["summary"]["putCallVolume"] == 1.0
    client.get("/api/options/AAPL")
    assert fake.options_calls == [("AAPL", None)]  # second answer from the cache
    other = client.get("/api/options/AAPL", params={"expiry": "2099-02-20"}).json()
    assert other["expiry"] == "2099-02-20" and len(fake.options_calls) == 2


def test_options_validation_and_404(client: TestClient) -> None:
    assert client.get("/api/options/NOPE").status_code == 404
    assert client.get("/api/options/AAPL", params={"expiry": "soon"}).status_code == 422


class TermProvider(FakeProvider):
    """Weekly expiries near today, so a term structure has several points to fetch."""

    def __init__(self) -> None:
        super().__init__()
        today = datetime.now(UTC).date()
        self.dates = [(today + timedelta(days=7 * k)).isoformat() for k in range(1, 7)]
        self.fail: dict[str, Exception] = {}
        # Expiry asked for -> the one the upstream answers with instead.
        self.serve: dict[str, str] = {}

    def options(self, symbol: str, expiry: str | None) -> dict[str, Any]:
        if symbol not in KNOWN:
            raise SymbolNotFound(symbol)
        self.options_calls.append((symbol, expiry))
        if expiry in self.fail:
            raise self.fail[expiry]
        chosen = self.serve.get(expiry or "", expiry if expiry in self.dates else self.dates[0])
        row = {"bid": 1.0, "ask": 1.2, "iv": 0.3, "volume": 10, "openInterest": 100}
        return {
            "symbol": symbol,
            "spot": 100.0,
            "expiries": self.dates,
            "expiry": chosen,
            "calls": [{"strike": 100.0, **row}],
            "puts": [{"strike": 100.0, **row}],
        }


@pytest.fixture
def term_fake() -> TermProvider:
    return TermProvider()


@pytest.fixture
def term_client(term_fake: TermProvider, tmp_path: Path) -> Iterator[TestClient]:
    app = create_app(provider=term_fake, database_url=f"sqlite:///{tmp_path}/t.db")
    with TestClient(app) as c:
        yield c


def test_options_term_shares_the_per_expiry_cache(
    term_client: TestClient, term_fake: TermProvider
) -> None:
    res = term_client.get("/api/options/aapl/term", params={"horizonDays": 30})
    assert res.status_code == 200
    body = res.json()
    assert res.headers["cache-control"].endswith("max-age=60")
    assert body["symbol"] == "AAPL" and body["spot"] == 100.0 and body["partial"] is False
    assert body["horizonDays"] == 30 and body["failed"] == [] and body["skipped"] == []
    assert [p["expiry"] for p in body["expiries"]] == term_fake.dates[:4]  # 7..28 days out
    assert {"expiry", "t", "daysToExpiry", "atmIv", "expectedMove", "expectedMovePct", "upper",
            "lower"} == set(body["expiries"][0])  # fmt: skip
    assert body["expiries"][0]["atmIv"] == 0.3
    # The nearest chain came with the expiry list and was not fetched again.
    assert sorted(e or "" for _, e in term_fake.options_calls) == sorted(
        ["", *term_fake.dates[1:4]]
    )
    n = len(term_fake.options_calls)
    one = term_client.get("/api/options/AAPL", params={"expiry": term_fake.dates[2]})
    assert one.status_code == 200 and one.json()["expiry"] == term_fake.dates[2]
    assert len(term_fake.options_calls) == n


def test_options_term_partial_when_one_expiry_fails(
    term_client: TestClient, term_fake: TermProvider
) -> None:
    term_fake.fail[term_fake.dates[2]] = ProviderError("boom")
    res = term_client.get("/api/options/AAPL/term", params={"horizonDays": 60, "maxPoints": 6})
    assert res.status_code == 200
    body = res.json()
    assert body["partial"] is True
    assert body["failed"] == [{"expiry": term_fake.dates[2], "reason": "upstream error"}]
    assert [p["expiry"] for p in body["expiries"]] == [
        d for d in term_fake.dates if d != term_fake.dates[2]
    ]
    assert res.headers["cache-control"].endswith("max-age=0")


def test_options_term_stops_after_a_refusal(
    term_client: TestClient, term_fake: TermProvider
) -> None:
    term_fake.fail.update({d: RateLimited("budget", retry_after=3) for d in term_fake.dates[1:]})
    body = term_client.get("/api/options/AAPL/term", params={"horizonDays": 60}).json()
    assert body["partial"] is True
    assert [p["expiry"] for p in body["expiries"]] == term_fake.dates[:1]
    assert {f["expiry"] for f in body["failed"]} == set(term_fake.dates[1:])
    assert len(term_fake.options_calls) <= 1 + 3  # nothing queued behind the first refusals


@pytest.mark.parametrize(
    ("exc", "reason"),
    [
        (RateLimited("budget", retry_after=3), "rate limited"),
        (UpstreamUnavailable("breaker open"), "upstream error"),
    ],
)
def test_options_term_submits_nothing_after_a_refusal_or_open_breaker(
    term_client: TestClient,
    term_fake: TermProvider,
    monkeypatch: pytest.MonkeyPatch,
    exc: Exception,
    reason: str,
) -> None:
    monkeypatch.setattr(market_service, "TERM_WORKERS", 1)  # one at a time: deterministic
    term_fake.fail[term_fake.dates[1]] = exc
    body = term_client.get("/api/options/AAPL/term", params={"horizonDays": 60}).json()
    assert term_fake.options_calls == [("AAPL", None), ("AAPL", term_fake.dates[1])]
    assert body["partial"] is True
    assert [p["expiry"] for p in body["expiries"]] == term_fake.dates[:1]
    by_expiry = {f["expiry"]: f["reason"] for f in body["failed"]}
    assert by_expiry[term_fake.dates[1]] == reason
    assert set(by_expiry) == set(term_fake.dates[1:])
    assert {by_expiry[d] for d in term_fake.dates[2:]} == {"not fetched after a refusal"}


def test_options_term_submits_nothing_after_the_deadline(
    term_client: TestClient, term_fake: TermProvider, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(market_service, "TERM_DEADLINE_S", 0.0)
    body = term_client.get("/api/options/AAPL/term", params={"horizonDays": 60}).json()
    assert term_fake.options_calls == [("AAPL", None)]
    assert body["partial"] is True
    assert [p["expiry"] for p in body["expiries"]] == term_fake.dates[:1]
    assert {f["expiry"]: f["reason"] for f in body["failed"]} == {
        d: "timed out" for d in term_fake.dates[1:]
    }


def test_options_term_deadline_with_no_chain_is_a_503(
    term_client: TestClient, term_fake: TermProvider, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(market_service, "TERM_DEADLINE_S", 0.0)
    yesterday = (datetime.now(UTC).date() - timedelta(days=2)).isoformat()
    term_fake.dates = [yesterday, *term_fake.dates]
    res = term_client.get("/api/options/AAPL/term")
    assert res.status_code == 503
    assert term_fake.options_calls == [("AAPL", None)]


def test_options_term_without_a_future_expiry_is_a_404(
    term_client: TestClient, term_fake: TermProvider
) -> None:
    past = datetime.now(UTC).date() - timedelta(days=3)
    term_fake.dates = [(past - timedelta(days=7 * k)).isoformat() for k in range(3)]
    assert term_client.get("/api/options/AAPL/term").status_code == 404
    assert term_fake.options_calls == [("AAPL", None)]


def test_options_term_drops_a_chain_of_another_expiry(
    term_client: TestClient, term_fake: TermProvider
) -> None:
    term_fake.serve[term_fake.dates[2]] = term_fake.dates[0]  # no longer listed upstream
    body = term_client.get(
        "/api/options/AAPL/term", params={"horizonDays": 60, "maxPoints": 6}
    ).json()
    assert body["partial"] is True
    assert body["failed"] == [{"expiry": term_fake.dates[2], "reason": "expiry no longer listed"}]
    expiries = [p["expiry"] for p in body["expiries"]]
    assert expiries == [d for d in term_fake.dates if d != term_fake.dates[2]]


def test_options_term_all_failed_raises_the_first_error(
    term_client: TestClient, term_fake: TermProvider
) -> None:
    # The nearest chain (the one that comes with the expiry list) is already expired, so
    # every chain of the term structure has to be fetched, and none can be.
    yesterday = (datetime.now(UTC).date() - timedelta(days=2)).isoformat()
    term_fake.dates = [yesterday, *term_fake.dates]
    term_fake.fail = {d: RateLimited("budget", retry_after=3) for d in term_fake.dates[1:]}
    res = term_client.get("/api/options/AAPL/term")
    assert res.status_code == 429 and res.headers["retry-after"] == "3"


def test_options_term_validation_and_404(term_client: TestClient) -> None:
    assert term_client.get("/api/options/NOPE/term").status_code == 404
    for params in ({"horizonDays": 0}, {"horizonDays": 401}, {"maxPoints": 2}, {"maxPoints": 25}):
        assert term_client.get("/api/options/AAPL/term", params=params).status_code == 422
    # The chain route is not shadowed.
    assert term_client.get("/api/options/AAPL").json()["expiry"]


def test_options_term_on_the_demo_provider(tmp_path: Path) -> None:
    app = create_app(provider=DemoProvider(), database_url=f"sqlite:///{tmp_path}/t.db")
    with TestClient(app) as c:
        res = c.get("/api/options/AAPL/term", params={"horizonDays": 120, "maxPoints": 6})
        assert res.status_code == 200
        body = res.json()
        assert 3 <= len(body["expiries"]) <= 6 and body["partial"] is False
        days = [p["daysToExpiry"] for p in body["expiries"]]
        assert days == sorted(days) and all(
            p["lower"] < body["spot"] < p["upper"] for p in body["expiries"]
        )


def test_events_404(client: TestClient) -> None:
    assert client.get("/api/events/NOPE").status_code == 404


def test_news_and_cache(client: TestClient, fake: FakeProvider) -> None:
    res = client.get("/api/news/AAPL", params={"limit": 5})
    assert res.status_code == 200
    assert res.json()[0]["title"] == "T"
    client.get("/api/news/aapl", params={"limit": 5})
    assert fake.news_calls == 1
    assert client.get("/api/news/AAPL", params={"limit": 0}).status_code == 422


def test_fundamentals(client: TestClient) -> None:
    res = client.get("/api/fundamentals/AAPL")
    assert res.status_code == 200
    body = res.json()
    assert body["info"]["marketCap"] == 10
    assert body["financials"]["income"]["rows"]["Other"] == [None]
    assert body["financials"]["balance"]["periods"] == ["2025-09-30"]
    quarterly = body["financials"]["quarterly"]
    assert quarterly["income"]["periods"] == ["2025-06-30", "2025-09-30"]
    assert quarterly["income"]["rows"]["Revenue"] == [1.0, 2.0]
    assert res.headers["cache-control"].endswith("max-age=600")


def test_fundamentals_without_filing_dates_are_cached_briefly() -> None:
    class Partial(FakeProvider):
        def __init__(self) -> None:
            super().__init__()
            self.fundamentals_calls = 0
            self.partial = True

        def fundamentals(self, symbol: str) -> dict[str, Any]:
            self.fundamentals_calls += 1
            out = super().fundamentals(symbol)
            return {**out, FILINGS_UNAVAILABLE: True} if self.partial else out

    fake = Partial()
    clock = Clock()
    s = Settings(fundamentals_ttl_s=6 * 3600, fundamentals_partial_ttl_s=300)
    market = MarketService(fake, settings=s, clock=clock)
    market.fundamentals("AAPL")
    clock.now += 299
    market.fundamentals("AAPL")
    assert fake.fundamentals_calls == 1
    clock.now += 2
    fake.partial = False
    assert FILINGS_UNAVAILABLE not in market.fundamentals("AAPL")
    assert fake.fundamentals_calls == 2
    # A complete answer keeps the full TTL.
    clock.now += 3600
    market.fundamentals("AAPL")
    assert fake.fundamentals_calls == 2


def test_fundamentals_404(client: TestClient) -> None:
    assert client.get("/api/fundamentals/NOPE").status_code == 404


def test_extended_quotes_mapping(client: TestClient) -> None:
    res = client.get("/api/quotes/extended", params={"symbols": "aapl,MSFT,ILQ,BRK,NOPE"})
    assert res.status_code == 200
    by = {q["symbol"]: q for q in res.json()}
    assert list(by) == ["AAPL", "MSFT", "ILQ", "BRK"]
    pre = by["AAPL"]
    assert pre["marketState"] == "PRE" and pre["preMarketPrice"] == 232.1
    # Change fields are computed against the regular price, not taken from Yahoo.
    assert pre["preMarketChange"] == pytest.approx(0.6)
    assert pre["preMarketChangePercent"] == pytest.approx(0.6 / 231.5 * 100)
    assert pre["preMarketTime"] == 1760430000 and pre["regularMarketTime"] == 1760385600
    post = by["MSFT"]
    assert post["postMarketChange"] == pytest.approx(-4.2)
    assert post["postMarketChangePercent"] == pytest.approx(-4.2 / 420.0 * 100)
    assert post["preMarketPrice"] is None and post["preMarketChange"] is None
    reg = by["ILQ"]
    assert reg["marketState"] == "REGULAR"
    assert reg["preMarketPrice"] is None and reg["postMarketChangePercent"] is None
    # Base <= 0: price kept, change fields null.
    brk = by["BRK"]
    assert brk["preMarketPrice"] == 1.0
    assert brk["preMarketChange"] is None and brk["preMarketChangePercent"] is None


def test_extended_quotes_cache_and_limits(client: TestClient, fake: FakeProvider) -> None:
    client.get("/api/quotes/extended", params={"symbols": "AAPL"})
    client.get("/api/quotes/extended", params={"symbols": "AAPL,NOPE"})
    client.get("/api/quotes/extended", params={"symbols": "AAPL,NOPE"})
    assert fake.extended_calls == [["AAPL"], ["NOPE"]]
    assert client.get("/api/quotes/extended", params={"symbols": ","}).status_code == 422
    too_many = ",".join(f"S{i}" for i in range(101))
    assert client.get("/api/quotes/extended", params={"symbols": too_many}).status_code == 422


def test_yahoo_extended_chunks_and_failure() -> None:
    yahoo = YahooProvider(min_interval=0, retries=0)
    seen: list[list[str]] = []

    def v7(chunk: list[str]) -> list[dict[str, Any]]:
        seen.append(chunk)
        if len(seen) == 2:
            raise RuntimeError("v7 changed")
        return [{"symbol": s, "regularMarketPrice": 10.0} for s in chunk]

    yahoo._v7_quote = v7  # type: ignore[method-assign]
    with pytest.raises(PartialQuotes) as ei:
        yahoo.extended_quotes([f"S{i}" for i in range(120)])
    assert [len(c) for c in seen] == [50, 50, 20]
    # The failed middle chunk is reported (no per-symbol fallback), successes kept.
    assert len(ei.value.quotes) == 70 and ei.value.failed == [f"S{i}" for i in range(50, 100)]


def test_v7_shape_error_is_not_retried(monkeypatch: pytest.MonkeyPatch) -> None:
    import yfinance.data

    calls = 0

    def raw(self: Any, url: str, params: Any = None) -> Any:
        nonlocal calls
        calls += 1
        return {"quoteResponse": {"result": "oops"}}

    monkeypatch.setattr(yfinance.data.YfData, "get_raw_json", raw)
    yahoo = YahooProvider(min_interval=0, retries=3)
    with pytest.raises(PartialQuotes):
        yahoo.extended_quotes(["AAPL"])
    assert calls == 1


class FlakyExtended(FakeProvider):
    def __init__(self) -> None:
        super().__init__()
        self.fail = True

    def extended_quotes(self, symbols: list[str]) -> list[dict[str, Any]]:
        if self.fail:
            self.extended_calls.append(list(symbols))
            raise PartialQuotes("down", [], list(symbols))
        return super().extended_quotes(symbols)


def test_failed_extended_chunk_is_not_cached_as_unknown(tmp_path: Path) -> None:
    prov = FlakyExtended()
    with TestClient(create_app(provider=prov, database_url=f"sqlite:///{tmp_path}/f.db")) as c:
        # Everything failed: 502, like /quotes on a provider error.
        assert c.get("/api/quotes/extended", params={"symbols": "AAPL"}).status_code == 502
        prov.fail = False
        res = c.get("/api/quotes/extended", params={"symbols": "AAPL"})
        assert [q["symbol"] for q in res.json()] == ["AAPL"]
        # Upstream recovered: not served from a poisoned None cache entry.
        assert prov.extended_calls == [["AAPL"], ["AAPL"]]


def _news(nid: str, t: int | None, url: str = "https://x") -> dict[str, Any]:
    return {"id": nid, "title": nid, "publisher": "P", "url": url, "time": t}


def test_news_multi_merge(client: TestClient, fake: FakeProvider) -> None:
    fake.news_by_symbol = {
        "AAPL": [_news("a", 10), _news("shared", 30), _news("old", None)],
        "MSFT": [_news("m", 20), _news("shared", 30)],
    }
    res = client.get("/api/news", params={"symbols": "aapl,msft,aapl", "limit": 4})
    assert res.status_code == 200
    body = res.json()
    assert [(n["id"], n["symbol"]) for n in body] == [
        ("shared", "AAPL"),
        ("m", "MSFT"),
        ("a", "AAPL"),
        ("old", "AAPL"),
    ]
    assert [
        n["id"] for n in client.get("/api/news", params={"symbols": "AAPL,MSFT", "limit": 2}).json()
    ] == ["shared", "m"]


def test_news_multi_failures_and_limits(client: TestClient, fake: FakeProvider) -> None:
    fake.news_fail = {"AAPL"}
    ok = client.get("/api/news", params={"symbols": "AAPL,MSFT"})
    assert ok.status_code == 200 and ok.json()[0]["symbol"] == "MSFT"
    fake.news_fail = {"AAPL", "MSFT"}
    assert client.get("/api/news", params={"symbols": "AAPL,MSFT,TSLA"}).status_code == 200
    # MSFT and TSLA are cached per symbol now; two never-fetched symbols that both fail:
    fake.news_fail = {"AAPL", "AMZN"}
    both = client.get("/api/news", params={"symbols": "AAPL,AMZN", "limit": 7})
    assert both.status_code == 502
    eleven = ",".join(f"S{i}" for i in range(11))
    assert client.get("/api/news", params={"symbols": eleven}).status_code == 422
    assert client.get("/api/news", params={"symbols": ","}).status_code == 422
    assert client.get("/api/news", params={"symbols": "A", "limit": 101}).status_code == 422


def test_partial_extended_failure_caches_only_successes(tmp_path: Path) -> None:
    class Half(FakeProvider):
        def extended_quotes(self, symbols: list[str]) -> list[dict[str, Any]]:
            self.extended_calls.append(list(symbols))
            good = [r for r in v7_rows() if r["symbol"] == "AAPL"]
            yahoo = YahooProvider()
            yahoo._v7_quote = lambda chunk: good  # type: ignore[method-assign]
            out = yahoo.extended_quotes(["AAPL"])
            raise PartialQuotes("half", out, [s for s in symbols if s != "AAPL"])

    prov = Half()
    with TestClient(create_app(provider=prov, database_url=f"sqlite:///{tmp_path}/h.db")) as c:
        res = c.get("/api/quotes/extended", params={"symbols": "AAPL,MSFT"})
        assert [q["symbol"] for q in res.json()] == ["AAPL"]
        c.get("/api/quotes/extended", params={"symbols": "AAPL,MSFT"})
        # AAPL cached; MSFT (failed chunk) is asked again.
        assert prov.extended_calls == [["AAPL", "MSFT"], ["MSFT"]]


def test_news_multi_keeps_items_without_id_or_url(client: TestClient, fake: FakeProvider) -> None:
    def item(title: str) -> dict[str, Any]:
        return {"id": None, "title": title, "publisher": "P", "url": None, "time": 1}

    fake.news_by_symbol = {"AAPL": [item("one"), item("two")], "MSFT": [item("three")]}
    res = client.get("/api/news", params={"symbols": "aapl,msft"})
    assert sorted(n["title"] for n in res.json()) == ["one", "three", "two"]


def test_provider_error_statuses(client: TestClient, fake: FakeProvider) -> None:
    errors: dict[str, ProviderError] = {
        "RATE": RateLimited("limited", 9),
        "DOWN": UpstreamUnavailable("offline"),
        "BAD": ProviderError("bad"),
    }
    expected = {"RATE": 429, "DOWN": 503, "BAD": 502}
    fake.events = lambda symbol: (_ for _ in ()).throw(errors[symbol])  # type: ignore[method-assign]
    for symbol, status in expected.items():
        res = client.get(f"/api/events/{symbol}")
        assert res.status_code == status, symbol
        assert res.headers.get("Retry-After") == ("9" if status == 429 else None)


def test_quotes_twice_within_ttl_one_call(client: TestClient, fake: FakeProvider) -> None:
    for _ in range(2):
        res = client.get("/api/quotes", params={"symbols": "AAPL,MSFT"})
        assert [q["symbol"] for q in res.json()] == ["AAPL", "MSFT"]
    assert fake.quote_calls == [["AAPL", "MSFT"]]


def test_unknown_quote_symbols_are_asked_again(client: TestClient, fake: FakeProvider) -> None:
    client.get("/api/quotes", params={"symbols": "AAPL,NOPE"})
    client.get("/api/quotes", params={"symbols": "AAPL,NOPE"})
    # The quote batch does not confirm absence, so NOPE is not remembered as unknown.
    assert fake.quote_calls == [["AAPL", "NOPE"], ["NOPE"]]


def test_news_routes_share_one_fetch(client: TestClient, fake: FakeProvider) -> None:
    assert client.get("/api/news", params={"symbols": "AAPL", "limit": 30}).status_code == 200
    assert client.get("/api/news/AAPL", params={"limit": 20}).status_code == 200
    assert fake.news_calls == 1 and fake.news_limits == [50]


def test_news_wider_request_refetches() -> None:
    fake = FakeProvider()
    fake.news_by_symbol = {"AAPL": [_news(f"n{i}", i) for i in range(100)]}
    market = MarketService(fake)
    assert len(market.news("aapl", 10)) == 10
    assert len(market.news("AAPL", 80)) == 80
    assert len(market.news("AAPL", 60)) == 60
    assert fake.news_limits == [50, 80]


class Clock:
    def __init__(self) -> None:
        self.now = 1000.0

    def __call__(self) -> float:
        return self.now


def test_quotes_stale_only_on_error() -> None:
    fake = FakeProvider()
    clock = Clock()
    market = MarketService(fake, settings=Settings(quote_ttl_s=15), clock=clock)
    first = market.quotes(["AAPL"])
    clock.now += 16
    # Stale: fetched again rather than served stale.
    assert market.quotes(["AAPL"]) == first
    assert len(fake.quote_calls) == 2
    clock.now += 16
    fake.quotes = lambda symbols: (_ for _ in ()).throw(UpstreamUnavailable("down"))  # type: ignore[method-assign]
    assert market.quotes(["AAPL"]) == first
    with pytest.raises(UpstreamUnavailable):
        market.quotes(["AAPL", "MSFT"])


def test_events_served_stale_while_refreshing() -> None:
    from concurrent.futures import ThreadPoolExecutor

    fake = FakeProvider()
    clock = Clock()
    calls: list[str] = []
    real_events = fake.events

    def events(symbol: str) -> dict[str, Any]:
        calls.append(symbol)
        return {**real_events(symbol), "n": len(calls)}

    fake.events = events  # type: ignore[method-assign]
    with ThreadPoolExecutor(max_workers=1) as pool:
        market = MarketService(fake, refresher=pool, clock=clock)
        assert market.events("AAPL")["n"] == 1
        clock.now += 6 * 3600 + 1
        assert market.events("AAPL")["n"] == 1  # stale, refresh queued
    assert market.events("AAPL")["n"] == 2
    assert calls == ["AAPL", "AAPL"]


def test_refresher_on_app_state(tmp_path: Path) -> None:
    app = create_app(provider=FakeProvider(), database_url=f"sqlite:///{tmp_path}/r.db")
    with TestClient(app):
        pool = app.state.cache_refresher
        assert pool.submit(lambda: 7).result(timeout=5) == 7
    with pytest.raises(RuntimeError):
        pool.submit(lambda: 7)


def _yahoo_v7(rows: list[dict[str, Any]] | None = None) -> tuple[YahooProvider, list[list[str]]]:
    """A YahooProvider whose v7 endpoint serves the fixture (or `rows`), and the chunks asked."""
    yahoo = YahooProvider(min_interval=0, retries=0)
    served = v7_rows() if rows is None else rows
    seen: list[list[str]] = []

    def v7(chunk: list[str]) -> list[dict[str, Any]]:
        seen.append(chunk)
        return [r for r in served if r["symbol"] in chunk]

    yahoo._v7_quote = v7  # type: ignore[method-assign]
    return yahoo, seen


def test_yahoo_quotes_map_v7_rows() -> None:
    yahoo, seen = _yahoo_v7()
    out = yahoo.quotes(["AAPL", "MSFT", "ILQ", "BRK", "NOPE"])
    assert seen == [["AAPL", "MSFT", "ILQ", "BRK", "NOPE"]]
    assert isinstance(out, QuoteList) and out.confirmed
    by = {q["symbol"]: q for q in out}
    assert list(by) == ["AAPL", "MSFT", "ILQ", "BRK"]
    assert by["AAPL"] == {
        "symbol": "AAPL",
        "last": 231.5,
        "prevClose": 229.59,
        "change": 1.91,
        "changePercent": 0.8312,
        "volume": None,
        "currency": "USD",
        "marketState": "PRE",
        "time": 1760385600,
    }
    # Without Yahoo's change fields they are derived from the previous close, if known.
    assert by["MSFT"]["change"] is None and by["MSFT"]["changePercent"] is None
    assert by["MSFT"]["marketState"] == "POST" and by["BRK"]["marketState"] == "CLOSED"
    assert by["BRK"]["last"] == 0.0
    derived = _yahoo_v7(
        [
            {
                "symbol": "X",
                "regularMarketPrice": 110.0,
                "regularMarketPreviousClose": 100.0,
                "regularMarketVolume": 1234.0,
            }
        ]
    )[0].quotes(["X"])[0]
    assert derived["change"] == pytest.approx(10.0)
    assert derived["changePercent"] == pytest.approx(10.0)
    assert derived["volume"] == 1234 and derived["currency"] is None and derived["time"] is None


def test_yahoo_quotes_chunks_of_fifty() -> None:
    yahoo, seen = _yahoo_v7([])
    out = yahoo.quotes([f"S{i}" for i in range(120)])
    assert [len(c) for c in seen] == [50, 50, 20]
    assert out == [] and isinstance(out, QuoteList) and not out.confirmed  # empty answers
    assert yahoo.quotes([]) == [] and len(seen) == 3


def _download_frame() -> pd.DataFrame:
    index = pd.to_datetime(["2025-10-13", "2025-10-14"])
    cols = pd.MultiIndex.from_tuples([("AAPL", "Close"), ("AAPL", "Volume")])
    return pd.DataFrame([[100.0, 10.0], [102.0, 20.0]], index=index, columns=cols)


def test_yahoo_quotes_fall_back_to_download(monkeypatch: pytest.MonkeyPatch) -> None:
    calls: list[dict[str, Any]] = []

    def download(symbols: list[str], **kwargs: Any) -> pd.DataFrame:
        calls.append({"symbols": symbols, **kwargs})
        return _download_frame()

    monkeypatch.setattr(yf, "download", download)
    yahoo = YahooProvider(min_interval=0, retries=0)

    def v7(chunk: list[str]) -> list[dict[str, Any]]:
        raise ProviderError("Yahoo v7 quote: unexpected payload")

    yahoo._v7_quote = v7  # type: ignore[method-assign]
    out = yahoo.quotes(["AAPL", "NOPE"])
    assert len(calls) == 1 and calls[0]["symbols"] == ["AAPL", "NOPE"]
    assert calls[0]["threads"] is False
    assert not (isinstance(out, QuoteList) and out.confirmed)
    assert [(q["symbol"], q["last"], q["prevClose"], q["volume"]) for q in out] == [
        ("AAPL", 102.0, 100.0, 20)
    ]


@pytest.mark.parametrize(
    ("failure", "expected"),
    [
        (YFRateLimitError(), RateLimited),
        (ConnectionError("offline"), UpstreamUnavailable),
    ],
)
def test_yahoo_quotes_rate_limit_and_outage_are_not_retried_by_download(
    monkeypatch: pytest.MonkeyPatch, failure: Exception, expected: type[ProviderError]
) -> None:
    def download(*args: Any, **kwargs: Any) -> pd.DataFrame:
        raise AssertionError("no fallback expected")

    monkeypatch.setattr(yf, "download", download)
    yahoo = YahooProvider(min_interval=0, retries=0, rate_limit_retries=0)

    def v7(chunk: list[str]) -> list[dict[str, Any]]:
        raise failure

    yahoo._v7_quote = v7  # type: ignore[method-assign]
    with pytest.raises(expected):
        yahoo.quotes(["AAPL"])


class V7Provider(FakeProvider):
    """Quotes from the v7 fixture through the real mapping; `v7_fails` forces the fallback."""

    def __init__(self) -> None:
        super().__init__()
        self.v7_fails = False

    def quotes(self, symbols: list[str]) -> list[dict[str, Any]]:
        self.quote_calls.append(list(symbols))
        yahoo, _ = _yahoo_v7()
        if self.v7_fails:
            # What the download fallback returns: rows, but no confirmation.
            return QuoteList(
                q for r in v7_rows() if r["symbol"] in symbols if (q := _v7_to_quote(r))
            )
        return yahoo.quotes(symbols)


def test_unknown_symbols_tombstoned_only_when_confirmed() -> None:
    prov = V7Provider()
    market = MarketService(prov)
    assert [q["symbol"] for q in market.quotes(["AAPL", "NOPE"])] == ["AAPL"]
    assert [q["symbol"] for q in market.quotes(["AAPL", "NOPE"])] == ["AAPL"]
    assert prov.quote_calls == [["AAPL", "NOPE"]]  # NOPE confirmed unknown: not asked again

    other = V7Provider()
    other.v7_fails = True
    market = MarketService(other)
    market.quotes(["AAPL", "NOPE"])
    market.quotes(["AAPL", "NOPE"])
    assert other.quote_calls == [["AAPL", "NOPE"], ["NOPE"]]


def test_quote_ttl_follows_market_state() -> None:
    states = {"REG": "REGULAR", "PRE": "PRE", "POST": "POSTPOST", "CLS": "CLOSED", "UNK": None}

    class Stateful(FakeProvider):
        def quotes(self, symbols: list[str]) -> list[dict[str, Any]]:
            self.quote_calls.append(list(symbols))
            return [{"symbol": s, "last": 1.0, "marketState": states[s]} for s in symbols]

    prov = Stateful()
    clock = Clock()
    settings = Settings(quote_ttl_s=15, extended_ttl_s=60, quote_closed_ttl_s=600)
    market = MarketService(prov, settings=settings, clock=clock)
    symbols = list(states)
    market.quotes(symbols)

    def refetched() -> set[str]:
        before = len(prov.quote_calls)
        market.quotes(symbols)
        return set(prov.quote_calls[-1]) if len(prov.quote_calls) > before else set()

    clock.now += 16
    assert refetched() == {"REG", "UNK"}
    clock.now += 50  # 66s after the first fetch; the pair was refetched 50s ago
    assert refetched() == {"REG", "UNK", "PRE", "POST"}
    clock.now += 540
    assert refetched() == {"REG", "UNK", "PRE", "POST", "CLS"}


NYSE = {"type": "equity", "timezone": "America/New_York", "session": "0930-1600"}


class StatefulClosed(FakeProvider):
    def quotes(self, symbols: list[str]) -> list[dict[str, Any]]:
        self.quote_calls.append(list(symbols))
        return [{"symbol": s, "last": 1.0, "marketState": "CLOSED"} for s in symbols]


def _closed_market(
    now: datetime, lookup: Any, closed_ttl: float = 600
) -> tuple[MarketService, StatefulClosed, Clock]:
    prov = StatefulClosed()
    clock = Clock()
    market = MarketService(
        prov,
        settings=Settings(quote_ttl_s=15, quote_closed_ttl_s=closed_ttl),
        clock=clock,
        session_lookup=lookup,
        utcnow=lambda: now,
    )
    return market, prov, clock


def _fresh_for(market: MarketService, prov: StatefulClosed, clock: Clock, upto: float) -> float:
    """Seconds (in steps of 10) until a closed quote is fetched again."""
    market.quotes(["AAPL"])
    start, fetched = clock.now, len(prov.quote_calls)
    while clock.now - start < upto:
        clock.now += 10
        market.quotes(["AAPL"])
        if len(prov.quote_calls) > fetched:
            return clock.now - start
    return upto


def test_closed_quote_is_fresh_until_the_next_open_capped_by_the_closed_ttl() -> None:
    # Wed 17:00 New York: the next open (Thu 09:30) is 16.5 hours away.
    evening = datetime(2026, 6, 17, 21, 0, tzinfo=UTC)
    market, prov, clock = _closed_market(evening, lambda s: NYSE, closed_ttl=100_000)
    assert _fresh_for(market, prov, clock, 70_000) == 59_400
    market, prov, clock = _closed_market(evening, lambda s: NYSE, closed_ttl=600)
    assert _fresh_for(market, prov, clock, 70_000) == 600
    # 09:29:30: the open is 30 seconds away.
    morning = datetime(2026, 6, 18, 13, 29, 30, tzinfo=UTC)
    market, prov, clock = _closed_market(morning, lambda s: NYSE)
    assert _fresh_for(market, prov, clock, 600) == 30


def test_closed_quote_uses_the_closed_ttl_without_known_hours() -> None:
    evening = datetime(2026, 6, 17, 21, 0, tzinfo=UTC)

    def broken(symbol: str) -> dict[str, Any] | None:
        raise RuntimeError("db down")

    crypto = {"type": "cryptocurrency", "timezone": "UTC", "session": "0000-2359"}
    for lookup in (None, lambda s: None, lambda s: crypto, broken):
        market, prov, clock = _closed_market(evening, lookup, closed_ttl=100)
        assert _fresh_for(market, prov, clock, 1_000) == 100


def test_metered_closed_ttl_of_a_day_lasts_until_the_next_open() -> None:
    # Twelve Data's default `quote_closed_ttl_s` is 24 hours: a quote of a closed market is
    # kept until the exchange opens (here 16.5 hours), never longer than a day.
    evening = datetime(2026, 6, 17, 21, 0, tzinfo=UTC)
    market, prov, clock = _closed_market(evening, lambda s: NYSE, closed_ttl=86_400)
    assert _fresh_for(market, prov, clock, 70_000) == 59_400
    friday = datetime(2026, 6, 19, 21, 0, tzinfo=UTC)  # the weekend: 64.5 hours to Monday
    market, prov, clock = _closed_market(friday, lambda s: NYSE, closed_ttl=86_400)
    assert _fresh_for(market, prov, clock, 100_000) == 86_400


def test_a_long_closed_ttl_needs_known_hours() -> None:
    evening = datetime(2026, 6, 17, 21, 0, tzinfo=UTC)
    market, prov, clock = _closed_market(evening, lambda s: None, closed_ttl=86_400)
    assert _fresh_for(market, prov, clock, 10_000) == 3_600


def test_closed_quote_during_the_regular_session_uses_the_normal_ttl() -> None:
    # Wed 10:00 New York: the exchange is open, yet the upstream says CLOSED (a halt, or
    # a lagging feed). Not worth a day of staleness.
    morning = datetime(2026, 6, 17, 14, 0, tzinfo=UTC)
    market, prov, clock = _closed_market(morning, lambda s: NYSE, closed_ttl=86_400)
    assert _fresh_for(market, prov, clock, 1_000) == 20  # quote_ttl_s is 15


def test_quote_ttl_is_at_least_the_pacers_interval() -> None:
    prov = FakeProvider()
    clock = Clock()
    pace = [120.0]
    market = MarketService(
        prov,
        settings=Settings(quote_ttl_s=15, extended_ttl_s=60),
        clock=clock,
        quote_pacer=lambda: pace[0],
    )
    market.quotes(["AAPL"])
    clock.now += 100  # past quote_ttl_s, within what the credits allow
    market.quotes(["AAPL"])
    assert len(prov.quote_calls) == 1
    clock.now += 21
    market.quotes(["AAPL"])
    assert len(prov.quote_calls) == 2
    pace[0] = 1.0  # a lighter load: the plain TTL again
    clock.now += 120
    market.quotes(["AAPL"])
    assert len(prov.quote_calls) == 3
    clock.now += 16
    market.quotes(["AAPL"])
    assert len(prov.quote_calls) == 4


def test_app_closed_quote_ttl_uses_stored_symbol_hours(tmp_path: Path) -> None:
    app = create_app(provider=StatefulClosed(), database_url=f"sqlite:///{tmp_path}/s.db")
    with TestClient(app):
        # The market service reads stored metadata through the symbol service.
        assert app.state.market_service._session_lookup == app.state.symbol_service.cached_info


def poll_once(poll: Poller, symbols: list[str]) -> dict[str, dict[str, Any]]:
    async def run() -> dict[str, dict[str, Any]]:
        return await poll(symbols)

    return asyncio.run(run())


def test_market_poller_shares_the_quote_cache(tmp_path: Path) -> None:
    fake = FakeProvider()
    app = create_app(provider=fake, database_url=f"sqlite:///{tmp_path}/p.db")
    with TestClient(app) as client:
        poll = market_poller(app.state.market_service, app.state.upstream_guard)
        polled = poll_once(poll, ["AAPL", "MSFT", "NOPE"])
        assert polled == {
            s: {
                "price": 101.0,
                "change": 1.0,
                "changePercent": 1.0,
                "dayVolume": 5,
                "dayHigh": None,
                "dayLow": None,
            }
            for s in ("AAPL", "MSFT")
        }
        res = client.get("/api/quotes", params={"symbols": "AAPL,MSFT"})
        assert [q["symbol"] for q in res.json()] == ["AAPL", "MSFT"]
        poll_once(poll, ["AAPL", "MSFT"])
    assert fake.quote_calls == [["AAPL", "MSFT", "NOPE"]]


def test_market_poller_runs_in_background_and_skips_rate_limits() -> None:
    guard = UpstreamGuard()
    modes: list[bool] = []
    fake = FakeProvider()
    outcome: list[Exception] = []

    def quotes(symbols: list[str]) -> list[dict[str, Any]]:
        modes.append(guard.in_background())
        if outcome:
            raise outcome[0]
        return []

    fake.quotes = quotes  # type: ignore[method-assign]
    poll = market_poller(MarketService(fake), guard)
    assert poll_once(poll, ["AAPL"]) == {}
    outcome.append(RateLimited("cooling down", 30))
    assert poll_once(poll, ["MSFT"]) == {}  # skipped, not raised
    assert modes == [True, True] and not guard.in_background()


# ---------------------------------------------------------------- v7 circuit


def _broken_v7(
    monkeypatch: pytest.MonkeyPatch, clock: Clock
) -> tuple[YahooProvider, list[list[str]], list[list[str]]]:
    """A YahooProvider whose v7 endpoint fails with a payload error; returns it, the v7
    chunks asked and the symbols downloaded."""
    v7_calls: list[list[str]] = []
    downloads: list[list[str]] = []

    def download(symbols: list[str], **kwargs: Any) -> pd.DataFrame:
        downloads.append(list(symbols))
        return _download_frame()

    monkeypatch.setattr(yf, "download", download)
    yahoo = YahooProvider(min_interval=0, retries=0, quote_v7_retry_s=300, clock=clock)

    def v7(chunk: list[str]) -> list[dict[str, Any]]:
        v7_calls.append(chunk)
        raise ProviderError("Yahoo v7 quote: unexpected payload")

    yahoo._v7_quote = v7  # type: ignore[method-assign]
    return yahoo, v7_calls, downloads


def test_v7_failure_skips_v7_for_a_while(monkeypatch: pytest.MonkeyPatch) -> None:
    clock = Clock()
    yahoo, v7_calls, downloads = _broken_v7(monkeypatch, clock)
    yahoo.quotes(["AAPL"])
    assert len(v7_calls) == 1 and len(downloads) == 1
    clock.now += 200
    yahoo.quotes(["AAPL"])
    assert len(v7_calls) == 1 and len(downloads) == 2  # v7 skipped, small batch downloaded
    clock.now += 101
    yahoo.quotes(["AAPL"])
    assert len(v7_calls) == 2  # retried after `quote_v7_retry_s`


def test_large_batches_are_not_downloaded(monkeypatch: pytest.MonkeyPatch) -> None:
    clock = Clock()
    yahoo, v7_calls, downloads = _broken_v7(monkeypatch, clock)
    many = [f"S{i}" for i in range(11)]
    with pytest.raises(UpstreamUnavailable):
        yahoo.quotes(many)
    assert len(v7_calls) == 1 and downloads == []
    with pytest.raises(UpstreamUnavailable):
        yahoo.quotes(many)
    assert len(v7_calls) == 1 and downloads == []


def test_skipped_quotes_do_not_open_the_unavailable_breaker(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from tickerglass_api.providers.guard import GuardedProvider

    yahoo, _, _ = _broken_v7(monkeypatch, Clock())
    guard = UpstreamGuard(burst=1000, rate_per_min=1e6)
    prov = GuardedProvider(yahoo, guard)
    with pytest.raises(UpstreamUnavailable):
        prov.quotes([f"S{i}" for i in range(11)])
    assert guard.snapshot()["unavailable"] is False


# ---------------------------------------------------------------- unknown quote symbols


def test_empty_v7_answer_is_not_confirmed() -> None:
    yahoo, _ = _yahoo_v7([])
    out = yahoo.quotes(["AAPL", "MSFT"])
    assert out == [] and not (isinstance(out, QuoteList) and out.confirmed)
    # A chunk that answered with some rows still confirms the rest of it.
    out = _yahoo_v7()[0].quotes(["AAPL", "NOPE"])
    assert isinstance(out, QuoteList) and out.confirmed


def test_unknown_quote_symbols_use_the_short_negative_ttl() -> None:
    prov = V7Provider()
    clock = Clock()
    settings = Settings(quote_negative_ttl_s=300, cache_negative_ttl_s=3600)
    market = MarketService(prov, settings=settings, clock=clock)
    market.quotes(["AAPL", "NOPE"])
    clock.now += 299
    market.quotes(["NOPE"])
    assert prov.quote_calls == [["AAPL", "NOPE"]]
    clock.now += 2
    market.quotes(["NOPE"])
    assert prov.quote_calls == [["AAPL", "NOPE"], ["NOPE"]]


# ---------------------------------------------------------------- live poller


class StatefulQuotes(FakeProvider):
    def __init__(self, state: str | None) -> None:
        super().__init__()
        self.state = state

    def quotes(self, symbols: list[str]) -> list[dict[str, Any]]:
        self.quote_calls.append(list(symbols))
        return [
            {"symbol": s, "last": 101.0, "change": 1.0, "marketState": self.state}
            for s in symbols
            if s in KNOWN
        ]


def test_closed_market_poll_respects_the_closed_ttl(tmp_path: Path) -> None:
    import time

    fake = StatefulQuotes("CLOSED")
    settings = Settings(live_poll_interval_s=0.01, quote_closed_ttl_s=600)
    app = create_app(
        provider=fake, database_url=f"sqlite:///{tmp_path}/c.db", settings_override=settings
    )
    with TestClient(app):
        poll = app.state.live_hub._poller
        assert set(poll_once(poll, ["AAPL"])) == {"AAPL"}
        time.sleep(0.05)
        assert set(poll_once(poll, ["AAPL"])) == {"AAPL"}
    assert fake.quote_calls == [["AAPL"]]  # the second poll came from the cache


def test_poll_during_cooldown_broadcasts_nothing(tmp_path: Path) -> None:
    import time

    fake = StatefulQuotes("REGULAR")
    settings = Settings(quote_ttl_s=0.01, upstream_cooldown_max_s=900)
    app = create_app(
        provider=fake, database_url=f"sqlite:///{tmp_path}/d.db", settings_override=settings
    )
    with TestClient(app) as client:
        poll = app.state.live_hub._poller
        assert set(poll_once(poll, ["AAPL", "MSFT"])) == {"AAPL", "MSFT"}
        time.sleep(0.05)
        app.state.upstream_guard.on_rate_limited(60)
        assert poll_once(poll, ["AAPL", "MSFT"]) == {}  # stale values are not live ticks
        # Interactive requests still get the stale values.
        res = client.get("/api/quotes", params={"symbols": "AAPL,MSFT"})
        assert [q["symbol"] for q in res.json()] == ["AAPL", "MSFT"]
    assert fake.quote_calls == [["AAPL", "MSFT"]]


JUNK_SYMBOLS = ["A..B", "AAPL\x00", "  ", "A B", "X" * 33, "A%2FB"]


@pytest.mark.parametrize("junk", JUNK_SYMBOLS)
def test_bulk_quotes_drop_invalid_symbols_and_answer_the_rest(
    client: TestClient, junk: str
) -> None:
    for route in ("/api/quotes", "/api/quotes/extended"):
        res = client.get(route, params={"symbols": f"aapl,{junk},msft"})
        assert res.status_code == 200, (route, junk)
        assert [q["symbol"] for q in res.json()] == ["AAPL", "MSFT"]


@pytest.mark.parametrize("route", ["/api/quotes", "/api/quotes/extended"])
def test_bulk_quotes_all_invalid_is_the_empty_case(client: TestClient, route: str) -> None:
    res = client.get(route, params={"symbols": "A..B,AAPL\x00, "})
    assert res.status_code == 422


def test_invalid_symbols_do_not_count_toward_the_quote_limit(client: TestClient) -> None:
    symbols = ",".join(["AAPL"] + ["A..B"] * 150)
    assert client.get("/api/quotes", params={"symbols": symbols[:2000]}).status_code == 200


@pytest.mark.parametrize("junk", JUNK_SYMBOLS)
def test_news_multi_drops_invalid_symbols(
    client: TestClient, fake: FakeProvider, junk: str
) -> None:
    fake.news_by_symbol = {"AAPL": [_news("a", 10)], "MSFT": [_news("m", 20)]}
    res = client.get("/api/news", params={"symbols": f"aapl,{junk},msft"})
    assert res.status_code == 200
    assert [(n["id"], n["symbol"]) for n in res.json()] == [("m", "MSFT"), ("a", "AAPL")]
    assert client.get("/api/news", params={"symbols": f"{junk},A..B"}).status_code == 422
