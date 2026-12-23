"""The SEC EDGAR client (docs/sec.md): headers, allowlist, limiter, back-off, gzip, caps."""

import gzip
import json
from collections.abc import Iterator, Mapping
from pathlib import Path

import pytest
from sqlalchemy import Engine, create_engine

from tickerglass_api.metrics import upstream
from tickerglass_api.models import AppMeta
from tickerglass_api.providers.base import ProviderError, UpstreamUnavailable
from tickerglass_api.services.holds import MAX_HOLD_S, UpstreamHold
from tickerglass_api.services.sec import client as sec_client
from tickerglass_api.services.sec.client import SecClient, _Limiter

UA = "Example Co admin@example.com"
URL = "https://data.sec.gov/submissions/CIK0000320193.json"

Reply = tuple[int, Mapping[str, str], bytes]


class FakeSend:
    def __init__(self, *replies: Reply | Exception) -> None:
        self.replies = list(replies)
        self.calls: list[tuple[str, Mapping[str, str], float]] = []

    def __call__(self, url: str, headers: Mapping[str, str], timeout: float) -> Reply:
        self.calls.append((url, headers, timeout))
        reply = self.replies.pop(0)
        if isinstance(reply, Exception):
            raise reply
        return reply


class Clock:
    def __init__(self) -> None:
        self.now = 1000.0
        self.slept: list[float] = []

    def __call__(self) -> float:
        return self.now

    def sleep(self, seconds: float) -> None:
        self.slept.append(seconds)
        self.now += seconds


@pytest.fixture
def engine(tmp_path: Path) -> Iterator[Engine]:
    eng = create_engine(f"sqlite:///{tmp_path}/t.db")
    AppMeta.__table__.create(eng)  # type: ignore[attr-defined]
    yield eng
    eng.dispose()


def make(send: FakeSend, clock: Clock | None = None, agent: str | None = UA) -> SecClient:
    clock = clock or Clock()
    return SecClient(lambda: agent, send=send, limiter=_Limiter(8, clock, clock.sleep))


def test_sends_the_user_agent_and_asks_for_gzip() -> None:
    send = FakeSend((200, {}, b'{"a": 1}'))
    assert make(send).get_json(URL) == {"a": 1}
    _, headers, _ = send.calls[0]
    assert headers["User-Agent"] == UA
    assert headers["Accept-Encoding"] == "gzip"


def test_gzip_bodies_are_unpacked() -> None:
    body = gzip.compress(json.dumps({"x": 2}).encode())
    send = FakeSend((200, {"Content-Encoding": "gzip"}, body))
    assert make(send).get_json(URL) == {"x": 2}


def test_gzip_bomb_is_refused() -> None:
    body = gzip.compress(b"0" * (sec_client.MAX_BODY_BYTES + 10))
    send = FakeSend((200, {"content-encoding": "gzip"}, body))
    with pytest.raises(ProviderError, match="too large"):
        make(send).get_bytes(URL)


def test_big_plain_body_is_refused() -> None:
    send = FakeSend((200, {}, b"0" * (sec_client.MAX_BODY_BYTES + 1)))
    with pytest.raises(ProviderError, match="too large"):
        make(send).get_bytes(URL)


@pytest.mark.parametrize(
    "url",
    [
        "https://evil.example/x",
        "http://www.sec.gov/x",
        "https://www.sec.gov.evil.example/x",
        "https://user@www.sec.gov@evil.example/x",
        "https://www.sec.gov:8443/x",
        "ftp://www.sec.gov/x",
    ],
)
def test_hosts_outside_the_allowlist_are_never_requested(url: str) -> None:
    send = FakeSend()
    with pytest.raises(ProviderError, match="host not allowed"):
        make(send).get_bytes(url)
    assert send.calls == []


def test_both_sec_hosts_are_allowed() -> None:
    send = FakeSend((200, {}, b"a"), (200, {}, b"b"))
    c = make(send)
    assert c.get_bytes("https://www.sec.gov/files/company_tickers.json") == b"a"
    assert c.get_bytes(URL) == b"b"


def test_no_user_agent_means_no_request() -> None:
    send = FakeSend()
    with pytest.raises(ProviderError, match="User-Agent"):
        make(send, agent=None).get_bytes(URL)
    assert send.calls == []


def test_requests_are_spaced_to_eight_per_second() -> None:
    clock = Clock()
    send = FakeSend(*[(200, {}, b"x")] * 9)
    c = make(send, clock)
    for _ in range(9):
        c.get_bytes(URL)
    # 8 requests per second: the 9th starts at least 8 gaps (1 s) after the first.
    assert clock.now - 1000.0 >= 1.0 - 1e-9
    assert all(s <= 0.125 + 1e-9 for s in clock.slept)


@pytest.mark.parametrize("status", [429, 403])
def test_rate_limit_backs_off_and_respects_retry_after(status: int) -> None:
    clock = Clock()
    send = FakeSend((status, {"Retry-After": "1200"}, b""), (200, {}, b"ok"))
    c = make(send, clock)
    with pytest.raises(UpstreamUnavailable, match="backing off 1200s"):
        c.get_bytes(URL)
    clock.now += 600
    with pytest.raises(UpstreamUnavailable):  # still backed off: no request goes out
        c.get_bytes(URL)
    assert len(send.calls) == 1
    clock.now += 601
    assert c.get_bytes(URL) == b"ok"


def test_retry_after_is_clamped_to_a_day(caplog: pytest.LogCaptureFixture) -> None:
    clock = Clock()
    send = FakeSend((429, {"Retry-After": "999999"}, b""), (200, {}, b"ok"))
    c = make(send, clock)
    with caplog.at_level("WARNING"), pytest.raises(UpstreamUnavailable, match="86400s"):
        c.get_bytes(URL)
    assert "HTTP 429" in caplog.text and "data.sec.gov" in caplog.text
    assert "CIK0000320193" not in caplog.text and UA not in caplog.text
    clock.now += 86401
    assert c.get_bytes(URL) == b"ok"


def test_rate_limit_without_retry_after_waits_ten_minutes() -> None:
    clock = Clock()
    send = FakeSend((429, {}, b""), (200, {}, b"ok"))
    c = make(send, clock)
    with pytest.raises(UpstreamUnavailable, match="600s"):
        c.get_bytes(URL)
    clock.now += 599
    with pytest.raises(UpstreamUnavailable):
        c.get_bytes(URL)
    clock.now += 2
    assert c.get_bytes(URL) == b"ok"


def test_failures_map_to_the_provider_errors_and_are_counted() -> None:
    before = upstream.snapshot()
    send = FakeSend(OSError("down"), (503, {}, b""), (404, {}, b""), (200, {}, b"fine"))
    c = make(send)
    with pytest.raises(UpstreamUnavailable):
        c.get_bytes(URL)
    with pytest.raises(UpstreamUnavailable):
        c.get_bytes(URL)
    with pytest.raises(ProviderError, match="404"):
        c.get_bytes(URL)
    c.get_bytes(URL)
    after = upstream.snapshot()

    def delta(outcome: str) -> int:
        return after.get(("sec", outcome), 0) - before.get(("sec", outcome), 0)

    assert (delta("unavailable"), delta("error"), delta("ok")) == (2, 1, 1)


def test_non_json_body_is_a_provider_error() -> None:
    with pytest.raises(ProviderError, match="not JSON"):
        make(FakeSend((200, {}, b"<html>"))).get_json(URL)


def test_the_pause_doubles_while_refused_and_resets_after_a_success() -> None:
    clock = Clock()
    send = FakeSend(*[(403, {}, b"")] * 6, (200, {}, b"ok"), (429, {}, b""))
    c = make(send, clock)
    for wait in (600, 1200, 2400, 4800, 7200, 7200):
        with pytest.raises(UpstreamUnavailable, match=f"backing off {wait}s"):
            c.get_bytes(URL)
        clock.now += wait + 1
    c.get_bytes(URL)
    with pytest.raises(UpstreamUnavailable, match="backing off 600s"):
        c.get_bytes(URL)


def test_a_request_waiting_its_turn_is_dropped_when_sec_refuses_another() -> None:
    clock = Clock()

    def sleep(seconds: float) -> None:
        clock.sleep(seconds)
        limiter.refused(0)  # another thread's answer arrives meanwhile

    limiter = _Limiter(8, clock, sleep)
    send = FakeSend((200, {}, b"a"))
    c = SecClient(lambda: UA, send=send, limiter=limiter)
    c.get_bytes(URL)
    with pytest.raises(UpstreamUnavailable):
        c.get_bytes(URL)
    assert len(send.calls) == 1


def test_the_pause_survives_a_restart(engine: Engine) -> None:
    wall = Clock()

    def client(send: FakeSend) -> SecClient:  # a new process: a fresh limiter
        limiter = _Limiter(8, Clock(), lambda _s: None)
        return SecClient(
            lambda: UA, send=send, limiter=limiter, hold=UpstreamHold(engine, "sec", wall)
        )

    with pytest.raises(UpstreamUnavailable):
        client(FakeSend((429, {}, b""))).get_bytes(URL)
    again = FakeSend((200, {}, b"ok"))
    with pytest.raises(UpstreamUnavailable):
        client(again).get_bytes(URL)
    assert again.calls == []
    wall.now += 601
    assert client(again).get_bytes(URL) == b"ok"


def test_a_stored_hold_keeps_the_longer_time_and_is_bounded(engine: Engine) -> None:
    wall = Clock()
    hold = UpstreamHold(engine, "x", wall)
    assert hold.left() == 0
    hold.extend(500)
    hold.extend(100)
    assert hold.left() == 500
    hold.extend(10**9)
    assert hold.left() == MAX_HOLD_S
    assert UpstreamHold(engine, "y", wall).left() == 0
