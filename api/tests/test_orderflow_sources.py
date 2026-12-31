"""The four stock connectors against fake services (`orderflow_sources_fake`).

The fakes encode our reading of each service's documentation; no connector has been run with a
live account."""

import asyncio
import contextlib
import datetime as dt
import ipaddress
import json
import ssl
import urllib.error
from collections.abc import Awaitable, Callable
from functools import partial
from pathlib import Path
from typing import Any

import pytest
from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec
from orderflow_sources_fake import (
    ACCESS,
    ALL_SECRETS,
    DB_KEY,
    REFRESH,
    SECRETS,
    Brokers,
    Gateway,
    MemoryTokens,
    Sink,
    fake_transports,
    mbp,
    ts_book,
)

from tickerglass_api.providers.stream import Backoff
from tickerglass_api.services.orderflow import session as session_module
from tickerglass_api.services.orderflow.session import SourceSession
from tickerglass_api.services.orderflow.sources import databento, schwab, tradestation
from tickerglass_api.services.orderflow.sources.common import ConnectorSource, us_market_open
from tickerglass_api.services.orderflow.sources.databento import Databento, DatabentoConfig
from tickerglass_api.services.orderflow.sources.ibkr import Ibkr, IbkrConfig, Ladder, local_address
from tickerglass_api.services.orderflow.sources.net import open_stream, tls_send, ws_connect
from tickerglass_api.services.orderflow.sources.schwab import Schwab, SchwabConfig
from tickerglass_api.services.orderflow.sources.tradestation import (
    TradeStation,
    TradeStationConfig,
)


def db(gateway: Gateway, **changes: Any) -> Databento:
    config = DatabentoConfig(api_key=DB_KEY)
    return Databento(config, fake_transports(gateway, Brokers(), **changes))


def tokens(**changes: Any) -> MemoryTokens:
    return MemoryTokens(
        {
            "access": f"{ACCESS}1",
            "refresh": f"{REFRESH}1",
            "access_ends": 1e12,
            "login_ends": None,
            **changes,
        }
    )


def ts(brokers: Brokers, store: MemoryTokens | None = None, **changes: Any) -> TradeStation:
    config = TradeStationConfig(api_key=SECRETS["api_key"], api_secret=SECRETS["api_secret"])
    brokers.issued = 1
    return TradeStation(config, fake_transports(Gateway(), brokers, **changes), store or tokens())


def sw(brokers: Brokers, store: MemoryTokens | None = None, **changes: Any) -> Schwab:
    config = SchwabConfig(app_key=SECRETS["app_key"], app_secret=SECRETS["app_secret"])
    brokers.issued = 1
    return Schwab(config, fake_transports(Gateway(), brokers, **changes), store or tokens())


def ib(brokers: Brokers, changes: dict[str, Any] | None = None, **config: Any) -> Ibkr:
    return Ibkr(IbkrConfig(**config), fake_transports(Gateway(), brokers, **(changes or {})))


async def until(check: Callable[[], Any], seconds: float = 2.0) -> None:
    async with asyncio.timeout(seconds):
        while not check():  # noqa: ASYNC110
            await asyncio.sleep(0.005)


@contextlib.asynccontextmanager
async def running(source: ConnectorSource, symbol: str = "AAPL") -> Any:
    sink = Sink()
    task = asyncio.create_task(source.stream(symbol, sink))
    try:
        yield sink, task
    finally:
        task.cancel()
        with contextlib.suppress(BaseException):
            await task


def run(test: Callable[[], Awaitable[None]]) -> None:
    async def main() -> None:
        async with asyncio.timeout(10):
            await test()

    asyncio.run(main())


def problem_is(source: ConnectorSource, fatal: bool) -> bool:
    problem = source.problem("AAPL")
    return problem is not None and problem[0] is fatal


def reason(source: ConnectorSource, symbol: str = "AAPL") -> str:
    problem = source.problem(symbol)
    assert problem is not None
    assert not any(secret in problem[1] for secret in ALL_SECRETS)
    return problem[1]


# ------------------------------------------------------------------- Databento


def test_databento_login_book_and_trade_sides() -> None:
    gateway = Gateway()

    async def main() -> None:
        async with running(db(gateway)) as (sink, _):
            await until(lambda: len(sink.books) == 4)
            assert sink.books[0].bids == [(189.99, 300.0)]  # the empty level is left out
            assert sink.books[0].asks == [(190.01, 200.0)]
            # B bought, A sold, N is counted in neither.
            assert [(t.price, t.size, t.side) for t in sink.ticks] == [
                (190.01, 5.0, 1),
                (189.99, 7.0, -1),
            ]
            assert sink.ticks[0].time_ms == 1767200000123

    run(main)
    assert gateway.hosts == [("xnas-itch.lsg.databento.com", 13000)]
    assert "encoding=json" in gateway.lines[0] and DB_KEY not in "".join(gateway.lines)
    assert gateway.lines[1:] == [
        "schema=mbp-10|stype_in=raw_symbol|symbols=AAPL|is_last=1",
        "start_session=0",
    ]


@pytest.mark.parametrize(
    ("auth_error", "record", "word"),
    [
        ("Authentication failed.", None, "API key"),
        ("User lacks a live license for XNAS.ITCH", None, "plan or licence"),
        (
            "",
            {"hd": {"rtype": 21}, "err": f"Invalid subscription {DB_KEY}", "code": 5},
            "live order book data",
        ),
        ("", {"hd": {"rtype": 21}, "err": "Symbol resolution failed", "code": 4}, "symbol"),
    ],
)
def test_databento_refusals_stop_for_good(
    auth_error: str, record: dict[str, Any] | None, word: str
) -> None:
    gateway = Gateway()
    gateway.auth_error, gateway.subscribe_error = auth_error, record

    async def main() -> None:
        source = db(gateway)
        async with running(source) as (sink, task):
            await until(lambda: source.problem("AAPL"))
            assert source.problem("AAPL")[0] is True  # type: ignore[index]
            assert word in reason(source)
            assert not task.done() and not sink.books
        async with running(source):  # the hub calling again dials nothing
            await asyncio.sleep(0.05)
        assert len(gateway.hosts) == 1

    run(main)


def test_databento_silence_and_drop_end_the_stream(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(databento, "READ_TIMEOUT_S", 0.1)
    gateway = Gateway()

    async def main() -> None:
        source = db(gateway)
        async with running(source) as (sink, task):
            await until(task.done)
            assert sink.books and "stopped answering" in reason(source)
        monkeypatch.setattr(databento, "READ_TIMEOUT_S", 5.0)
        async with running(source) as (sink, task):  # connects again, the problem goes
            await until(lambda: sink.books)
            assert source.problem("AAPL") is None
            gateway.readers[-1].feed_eof()
            await until(task.done)
            assert "closed" in reason(source)

    run(main)


def test_no_depth_is_reported_only_in_market_hours() -> None:
    async def main() -> None:
        for market_open in (True, False):
            gateway = Gateway()
            gateway.records = []
            source = db(gateway, market_open=lambda _, o=market_open: o)
            async with running(source) as (sink, _):
                await asyncio.sleep(0.25)
                assert not sink.books and sink.beats
                if market_open:
                    assert "live order book data" in reason(source)
                    gateway.push(gateway.readers[-1], mbp())
                    await until(lambda: sink.books)
                assert source.problem("AAPL") is None

    run(main)


def test_test_button_outcomes() -> None:
    async def main() -> None:
        assert await db(Gateway()).test() == {"ok": True, "symbol": "AAPL"}
        quiet = Gateway()
        quiet.records = []
        closed = await db(quiet, market_open=lambda _: False).test()
        assert closed["ok"] and closed["code"] == "market_closed"
        failed = await db(quiet).test()
        assert (failed["ok"], failed["code"]) == (False, "no_depth")
        bad = Gateway()
        bad.key = "x" * 32
        assert (await db(bad).test())["code"] == "auth"
        quiet.silent = True
        assert not (await db(quiet).test())["ok"]

    run(main)


def test_dataset_cannot_point_elsewhere() -> None:
    for value in ("evil.com/x.y", "a.b.c", "x@host.com"):
        with pytest.raises(ValueError):
            DatabentoConfig(api_key=DB_KEY, dataset=value)


def test_a_slow_setup_is_not_silence(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(session_module, "SILENCE_S", 0.1)
    gateway = Gateway()
    dial = gateway.dial

    async def slow(host: str, port: int) -> Any:
        await asyncio.sleep(0.4)  # longer than the silence limit
        return await dial(host, port)

    async def main() -> None:
        source = db(gateway, dial=slow)
        session = SourceSession(
            source,
            "AAPL",
            on_trades=lambda *_: None,
            backoff_factory=lambda: Backoff(0.02, 0.05),
            clock=source.t.clock,
            check_s=0.01,
        )
        session.start()
        try:
            await until(lambda: session.state() == "live")
            assert len(gateway.hosts) == 1
        finally:
            await session.close()

    run(main)


def test_the_session_drops_the_book_and_says_why(monkeypatch: pytest.MonkeyPatch) -> None:
    """Through the hub's `SourceSession`: state, reason and book follow the problem."""
    monkeypatch.setattr(session_module, "SILENCE_S", 0.2)
    gateway = Gateway()

    async def main() -> None:
        source = db(gateway, no_depth_s=30)
        got: list[Any] = []
        session = SourceSession(
            source,
            "AAPL",
            on_trades=lambda _, trades: got.extend(trades),
            backoff_factory=lambda: Backoff(0.02, 0.05),
            clock=source.t.clock,
            check_s=0.01,
        )
        session.start()
        try:
            await until(lambda: session.state() == "live")
            assert len(got) == 2
            gateway.push(gateway.readers[-1], {"hd": {"rtype": 21}, "err": "boom", "code": 6})
            await until(lambda: session.state() == "stale")
            assert session.book is None
            assert session.status_reason() == "Databento reported an error. Reconnecting."
            # A silent gateway: no book, however long nothing comes.
            gateway.silent = True
            await asyncio.sleep(0.3)
            assert session.book is None
            gateway.silent = False
            source._cooldown_until = 0
            await until(lambda: session.state() == "live")
            assert session.status_reason() is None
            gateway.silent = True
            await until(lambda: session.book is None)
        finally:
            await session.close()

    run(main)


# ------------------------------------------------------------------- TradeStation


def test_tradestation_stream_replaces_the_book() -> None:
    brokers = Brokers()
    brokers.stream_messages = [ts_book(), {"Heartbeat": 2}, ts_book("189.98", "1,500")]

    async def main() -> None:
        async with running(ts(brokers)) as (sink, _):
            await until(lambda: len(sink.books) == 2)
            assert sink.books[1].bids == [(189.98, 1500.0)]
            assert not sink.ticks

    run(main)
    url, headers, _ = brokers.requests[-1]
    assert url.endswith("/marketdepth/aggregates/AAPL?maxlevels=20")
    assert headers["Authorization"] == f"Bearer {ACCESS}1"


def test_tradestation_renews_early_and_after_a_401() -> None:
    async def main() -> None:
        brokers = Brokers()
        store = tokens(access_ends=0)  # about to end
        async with running(ts(brokers, store)) as (sink, _):
            await until(lambda: sink.books)
        assert store.writes == 1 and store.tokens
        assert store.tokens["access"] == f"{ACCESS}2"
        assert store.tokens["refresh"] == f"{REFRESH}1"  # not sent again: kept
        brokers, store = Brokers(), tokens()
        brokers.reject_access, brokers.rotate = True, True
        async with running(ts(brokers, store)) as (sink, _):
            await until(lambda: sink.books)
        assert store.tokens and store.tokens["refresh"] == f"{REFRESH}2"

    run(main)


def test_tradestation_dead_refresh_token_means_log_in_again() -> None:
    async def main() -> None:
        brokers = Brokers()
        brokers.token_status = 400
        store = tokens(access_ends=0)
        source = ts(brokers, store)
        async with running(source):
            await until(lambda: source.problem("AAPL"))
            assert "Log in again" in reason(source)
        assert source.login_state() == ("expired", None)

    run(main)


@pytest.mark.parametrize(
    ("status", "messages", "fatal", "word"),
    [
        (403, [], True, "depth"),
        (429, [], False, "limit"),
        (400, [], True, "symbol"),
        (200, [{"Error": "DualLogon", "Message": f"{ACCESS}1"}], True, "another login"),
        (200, [{"StreamStatus": "GoAway"}], False, "Reconnecting"),
        (200, ["{broken\n"], False, "could not be read"),
    ],
)
def test_tradestation_errors(status: int, messages: list[Any], fatal: bool, word: str) -> None:
    brokers = Brokers()
    brokers.stream_status, brokers.stream_messages = status, messages

    async def main() -> None:
        source = ts(brokers)
        async with running(source):
            await until(lambda: source.problem("AAPL"))
            assert source.problem("AAPL")[0] is fatal  # type: ignore[index]
            assert word in reason(source)

    run(main)


def test_tradestation_silence_and_end(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(tradestation, "READ_TIMEOUT_S", 0.1)

    async def main() -> None:
        for end, word in ((False, "stopped answering"), (True, "ended")):
            brokers = Brokers()
            brokers.stream_end = end
            source = ts(brokers)
            async with running(source) as (_, task):
                await until(task.done)
                assert word in reason(source)
            assert brokers.streams[-1].closed

    run(main)


def test_stream_reader_reads_chunks_and_follows_no_redirect() -> None:
    seen: list[bytes] = []

    async def serve(reader: asyncio.StreamReader, writer: asyncio.StreamWriter) -> None:
        request = await reader.readuntil(b"\r\n\r\n")
        seen.append(request)
        if request.startswith(b"GET /moved"):
            writer.write(b"HTTP/1.1 302 Found\r\nLocation: http://127.0.0.1:1/\r\n\r\n")
        else:
            writer.write(b"HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n")
            writer.write(b"4\r\nab\nc\r\n2\r\nd\n\r\n0\r\n\r\n")
        await writer.drain()
        writer.close()

    async def main() -> None:
        server = await asyncio.start_server(serve, "127.0.0.1", 0)
        base = f"http://127.0.0.1:{server.sockets[0].getsockname()[1]}"
        async with server:
            stream = await open_stream(f"{base}/a?b=1", {"Authorization": "Bearer x"})
            assert stream.status == 200
            assert b"".join([c async for c in stream.chunks()]) == b"ab\ncd\n"
            await stream.close()
            moved = await open_stream(f"{base}/moved", {"Authorization": "Bearer x"})
            assert moved.status == 302
            await moved.close()
        with pytest.raises(ValueError):
            await open_stream("http://example.com/", {})

    run(main)
    assert len(seen) == 2


# ------------------------------------------------------------------- Schwab


def test_schwab_shares_one_connection_and_unsubscribes() -> None:
    brokers = Brokers()

    async def main() -> None:
        source = sw(brokers)
        async with running(source) as (first, _):
            await until(lambda: first.books)
            assert first.books[0].bids == [(189.99, 300.0)]
            async with running(source, "MSFT") as (second, _):
                await until(lambda: second.books)
            assert len(brokers.schwab) == 1
            sent = [r["requests"][0] for r in brokers.schwab[0].sent_json()]
            assert sent[0]["command"] == "LOGIN"
            assert sent[0]["parameters"]["Authorization"] == f"{ACCESS}1"
            assert sent[-1]["command"] == "UNSUBS"
            assert sent[-1]["parameters"] == {"keys": "MSFT"}
        assert brokers.schwab[0].closed

    run(main)


def test_schwab_follows_the_listing_and_tries_the_other(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(schwab, "OTHER_AFTER_S", 0.05)

    async def main() -> None:
        brokers = Brokers()
        brokers.exchange_name, brokers.book_service = "NYSE", "NYSE_BOOK"
        async with running(sw(brokers), "F") as (sink, _):
            await until(lambda: sink.books)
        services = [r["requests"][0]["service"] for r in brokers.schwab[0].sent_json()]
        assert services[:2] == ["ADMIN", "NYSE_BOOK"] and "NASDAQ_BOOK" not in services
        brokers = Brokers()
        brokers.exchange_name, brokers.book_service = "?", "NYSE_BOOK"
        async with running(sw(brokers), "F") as (sink, _):
            await until(lambda: sink.books)

    run(main)


def test_schwab_errors(monkeypatch: pytest.MonkeyPatch) -> None:
    async def main() -> None:
        # Login denied: once with a renewed token, then for good.
        brokers = Brokers()
        brokers.login_code = 3
        source = sw(brokers)
        for attempt, fatal in ((1, False), (2, True)):
            source._problems.clear()
            async with running(source):
                await until(partial(problem_is, source, fatal))
                assert len(brokers.schwab) == attempt and "login" in reason(source)
        # "Close connection": one streaming connection per user.
        brokers = Brokers()
        source = sw(brokers)
        async with running(source) as (sink, task):
            await until(lambda: sink.books)
            brokers.schwab[0].feed({"response": [{"service": "ADMIN", "content": {"code": 12}}]})
            await until(task.done)
            assert "one streaming connection" in reason(source)
        # A dropped socket.
        source = sw(Brokers())
        brokers = source.t.ws_connect.__self__  # type: ignore[attr-defined]
        async with running(source) as (sink, task):
            await until(lambda: sink.books)
            brokers.schwab[0].drop()
            await until(task.done)
            assert "closed the stream" in reason(source)
        # The token only goes to Schwab's own hosts.
        brokers = Brokers()
        brokers.streamer_url = "wss://streamer.evil.example/ws"
        source = sw(brokers)
        async with running(source) as (_, task):
            await until(task.done)
            assert "unexpected stream address" in reason(source)
        assert not brokers.schwab
        # The seven days are over.
        source = sw(Brokers(), tokens(login_ends=1.0))
        async with running(source):
            await until(lambda: source.problem("AAPL"))
            assert "Log in again" in reason(source)
        assert source.login_state() == ("expired", 1)
        soon = sw(Brokers(), tokens(login_ends=source.t.now() + 3600))
        assert soon.login_state()[0] == "expiring"

    run(main)


# ------------------------------------------------------------------- Interactive Brokers


def test_ladder_replaces_rows_and_leaves_out_contradictions() -> None:
    ladder = Ladder()
    ladder.apply(
        [
            {"row": 0, "price": "99", "bid": "100"},
            {"row": 1, "price": "100", "bid": "1,000"},
            {"row": 2, "focus": 1, "price": "5 @ 101"},
            {"row": 3, "price": "102", "ask": "300"},
            {"row": 4, "price": "100.5", "ask": "7"},  # an ask below the last price
            {"row": 5, "price": "101.5", "bid": "7"},  # a bid above it
        ]
    )
    book = ladder.book()
    assert sorted(book.bids) == [(99.0, 100.0), (100.0, 1000.0)]
    assert book.asks == [(102.0, 300.0)]
    ladder.apply([{"row": 1, "price": "100", "ask": "50"}, {"row": 0, "price": ""}])
    ladder.last = None
    ladder.apply([{"row": 2, "price": "101"}])
    book = ladder.book()  # the newer ask wins over the older bids it crosses
    assert (100.0, 50.0) in book.asks and not any(p >= 100 for p, _ in book.bids)


def test_ibkr_stream_one_ladder_and_unsubscribe() -> None:
    brokers = Brokers()

    async def main() -> None:
        source = ib(brokers, trust_self_signed="true")
        async with running(source) as (sink, _):
            await until(lambda: sink.books)
            assert sink.books[0].bids == [(189.99, 300.0)]
            assert sink.books[0].asks == [(190.01, 200.0)]
            assert brokers.ib[0].sent[0] == "sbd+U1234567+265598"
            async with running(source, "MSFT") as (other, _):
                await until(lambda: source.problem("MSFT"))
                assert "one order book" in reason(source, "MSFT")
                assert not other.books and len(brokers.ib) == 1
            assert (await source.test())["ok"]
        assert brokers.ib[0].sent[-1] == "ubd+U1234567"
        async with running(source, "MSFT") as (sink, _):
            await until(lambda: sink.books)

    run(main)
    assert brokers.verify and not any(brokers.verify)
    assert not any("ssodh" in url for url, _, _ in brokers.requests)


@pytest.mark.parametrize("take_over", [False, True])
def test_ibkr_takes_over_only_when_switched_on(take_over: bool) -> None:
    brokers = Brokers()
    brokers.authenticated, brokers.competing = False, True

    async def main() -> None:
        source = ib(brokers, take_over=take_over)
        async with running(source):
            await until(lambda: source.problem("AAPL"))
            assert ("session is active" in reason(source)) is not take_over

    run(main)
    body = next(b for url, _, b in brokers.requests if url.endswith("/ssodh/init"))
    assert json.loads(body) == {"publish": True, "compete": take_over}


def test_ibkr_errors_certificate_and_silence() -> None:
    async def main() -> None:
        brokers = Brokers()
        brokers.cert_error = True
        source = ib(brokers)
        async with running(source):
            await until(lambda: source.problem("AAPL"))
            assert "certificate" in reason(source)
        assert all(brokers.verify)  # not switched off without the confirmation
        brokers = Brokers()
        brokers.ib_error = "No market data permissions: subscription required U1234567"
        source = ib(brokers)
        async with running(source):
            await until(lambda: source.problem("AAPL"))
            assert "subscription" in reason(source) and "U1234567" not in reason(source)
        brokers = Brokers()
        source = ib(brokers)
        source.alive_s, source.lost_s = 0.05, 0.15
        async with running(source) as (sink, task):
            await until(lambda: sink.books)
            await until(task.done)
            assert "stopped answering" in reason(source)

    run(main)


@pytest.mark.parametrize(
    "gateway",
    [
        "http://localhost:5000",
        "https://user:pw@localhost:5000",
        "https://localhost:5000/admin",
        "https://localhost:5000?x=1",
        "https://localhost:22",
        "ftp://localhost",
        "https://",
    ],
)
def test_ibkr_gateway_address_is_checked(gateway: str) -> None:
    with pytest.raises(ValueError):
        IbkrConfig(gateway=gateway)


def test_ibkr_gateway_must_be_local() -> None:
    assert all(local_address(a) for a in ("127.0.0.1", "::1", "192.168.1.5", "10.0.0.2"))
    assert not any(
        local_address(a) for a in ("93.184.216.34", "169.254.169.254", "0.0.0.0", "fe80::1", "x")
    )

    async def main() -> None:
        brokers = Brokers()
        source = ib(brokers, gateway="https://evil.example:5000", trust_self_signed=True)
        async with running(source):
            await until(lambda: source.problem("AAPL"))
            assert "private network" in reason(source)
        assert not brokers.requests  # nothing was sent

    run(main)


def test_symbols_and_market_hours() -> None:
    source = db(Gateway())
    assert all(source.supports(s) for s in ("AAPL", "BRK-B", "BRK.B"))
    assert not any(source.supports(s) for s in ("VOD.L", "SAP.DE", "SHOP.TO", "^GSPC"))
    assert us_market_open(1798642800)  # Wed 2026-12-30 10:00 New York
    assert not us_market_open(1798642800 + 8 * 3600)
    assert not us_market_open(1798642800 + 2 * 86400)  # New Year's Day


def self_signed(tmp_path: Path) -> ssl.SSLContext:
    key = ec.generate_private_key(ec.SECP256R1())
    name = x509.Name([x509.NameAttribute(x509.NameOID.COMMON_NAME, "localhost")])
    now = dt.datetime.now(dt.UTC)
    san = x509.SubjectAlternativeName([x509.IPAddress(ipaddress.ip_address("127.0.0.1"))])
    cert = (
        x509.CertificateBuilder()
        .subject_name(name)
        .issuer_name(name)
        .public_key(key.public_key())
        .serial_number(1)
        .not_valid_before(now - dt.timedelta(days=1))
        .not_valid_after(now + dt.timedelta(days=1))
        .add_extension(san, critical=False)
        .sign(key, hashes.SHA256())
    )
    pem = tmp_path / "gateway.pem"
    pem.write_bytes(
        key.private_bytes(
            serialization.Encoding.PEM,
            serialization.PrivateFormat.PKCS8,
            serialization.NoEncryption(),
        )
        + cert.public_bytes(serialization.Encoding.PEM)
    )
    context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    context.load_cert_chain(pem)
    return context


def test_ibkr_stays_on_the_checked_address() -> None:
    lookups: list[str] = []

    def rebinding(host: str) -> list[str]:
        lookups.append(host)
        return ["127.0.0.1"] if len(lookups) == 1 else ["93.184.216.34"]

    async def main() -> None:
        brokers = Brokers()
        source = ib(brokers, {"resolve": rebinding}, trust_self_signed=True)
        async with running(source) as (sink, _):
            await until(lambda: sink.books)
        assert len(lookups) == 1
        assert len(brokers.pinned) > 4 and set(brokers.pinned) == {"127.0.0.1"}

    run(main)


def test_limits_are_waits_not_the_end() -> None:
    async def main() -> None:
        brokers = Brokers()
        source = ib(brokers)
        answer = brokers.send
        source.t.send = lambda *a, **k: (429, {}, b"{}")
        async with running(source):
            await until(lambda: source.problem("AAPL"))
            assert source.problem("AAPL")[0] is False  # type: ignore[index]
            assert source._cooldown_until - source.t.clock() > 800
        source.t.send = answer
        for code, text in ((3, "boom"), (None, "Too many open connections")):
            gateway = Gateway()
            gateway.subscribe_error = {"hd": {"rtype": 21}, "err": text, "code": code}
            databento_source = db(gateway)
            async with running(databento_source):
                await until(lambda d=databento_source: d.problem("AAPL"))
                assert databento_source.problem("AAPL")[0] is False  # type: ignore[index]
                assert "limit" in reason(databento_source)

    run(main)


def test_new_symbols_are_limited_per_user() -> None:
    offset = [0.0]
    source = db(Gateway(), clock=lambda: offset[0])
    assert all(source.admit("a", f"S{i}") is None for i in range(60))
    assert source.admit("a", "NEW") and source.admit("a", "S0") is None
    assert source.admit("b", "NEW") is None
    offset[0] = 601
    assert source.admit("a", "NEW") is None


def test_pinned_connections_keep_the_host_name(tmp_path: Path) -> None:
    """A name that does not resolve: only the pinned address can reach the server."""
    from websockets.asyncio.server import serve

    context = self_signed(tmp_path)
    names: list[str | None] = []
    context.sni_callback = lambda sock, name, ctx: names.append(name)
    hosts: list[str] = []

    async def answer(reader: asyncio.StreamReader, writer: asyncio.StreamWriter) -> None:
        request = await reader.readuntil(b"\r\n\r\n")
        hosts.extend(x for x in request.decode().split("\r\n") if x.startswith("Host:"))
        writer.write(b"HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: close\r\n\r\nhi")
        await writer.drain()
        writer.close()

    async def echo(socket: Any) -> None:
        await socket.send(socket.request.headers["Host"])

    async def main() -> None:
        http = await asyncio.start_server(answer, "127.0.0.1", 0, ssl=context)
        port = http.sockets[0].getsockname()[1]
        async with http, serve(echo, "127.0.0.1", 0, ssl=context) as ws:
            url = f"https://gateway.invalid:{port}/a"
            got = await asyncio.to_thread(tls_send, url, {}, 3.0, None, False, "127.0.0.1")
            assert (got[0], got[2]) == (200, b"hi")
            with pytest.raises(ssl.SSLCertVerificationError):
                await asyncio.to_thread(tls_send, url, {}, 3.0, None, True, "127.0.0.1")
            ws_port = ws.sockets[0].getsockname()[1]
            conn = await ws_connect(f"wss://gateway.invalid:{ws_port}/w", {}, False, "127.0.0.1")
            assert await conn.recv() == f"gateway.invalid:{ws_port}"
            await conn.close()
        assert hosts == [f"Host: gateway.invalid:{port}"]
        assert names == ["gateway.invalid"] * 3

    run(main)


def test_real_transports_check_certificates_and_follow_no_redirect(tmp_path: Path) -> None:
    """The HTTPS and WebSocket code the fakes replace, against a local self-signed server."""
    from websockets.asyncio.server import serve

    context = self_signed(tmp_path)

    async def answer(reader: asyncio.StreamReader, writer: asyncio.StreamWriter) -> None:
        request = await reader.readuntil(b"\r\n\r\n")
        status = "302 Found\r\nLocation: /b" if b" /a " in request else "200 OK"
        head = f"HTTP/1.1 {status}\r\nContent-Length: 2\r\nConnection: close\r\n\r\nhi"
        writer.write(head.encode())
        await writer.drain()
        writer.close()

    async def echo(socket: Any) -> None:
        await socket.send(socket.request.headers.get("Cookie", ""))

    async def main() -> None:
        http = await asyncio.start_server(answer, "127.0.0.1", 0, ssl=context)
        base = f"https://127.0.0.1:{http.sockets[0].getsockname()[1]}"
        async with http, serve(echo, "127.0.0.1", 0, ssl=context) as ws:
            url = f"wss://127.0.0.1:{ws.sockets[0].getsockname()[1]}/v1/api/ws"
            with pytest.raises(urllib.error.URLError) as refused:
                await asyncio.to_thread(tls_send, f"{base}/b", {}, 3.0)
            assert isinstance(refused.value.reason, ssl.SSLCertVerificationError)
            status, _, body = await asyncio.to_thread(tls_send, f"{base}/b", {}, 3.0, None, False)
            assert (status, body) == (200, b"hi")
            moved = await asyncio.to_thread(tls_send, f"{base}/a", {}, 3.0, None, False)
            assert moved[0] == 302
            with pytest.raises(ssl.SSLCertVerificationError):
                await ws_connect(url, {})
            conn = await ws_connect(url, {"Cookie": "api=1"}, False)
            assert await conn.recv() == "api=1"
            await conn.close()

    run(main)
