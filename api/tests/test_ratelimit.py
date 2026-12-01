"""The shared sliding-window limiter (`ratelimit.py`), extracted from the Ask AI cloud limit."""

import pytest

from tickerglass_api import ratelimit
from tickerglass_api.ratelimit import SlidingWindowLimiter
from tickerglass_api.routes import ai


class Clock:
    def __init__(self) -> None:
        self.now = 1000.0

    def __call__(self) -> float:
        return self.now


@pytest.fixture
def clock(monkeypatch: pytest.MonkeyPatch) -> Clock:
    c = Clock()
    monkeypatch.setattr(ratelimit.time, "monotonic", c)
    return c


def test_allows_the_limit_then_refuses_until_the_oldest_hit_leaves(clock: Clock) -> None:
    limiter = SlidingWindowLimiter()
    assert [limiter.allowed("k", 3) for _ in range(3)] == [True, True, True]
    assert limiter.allowed("k", 3) is False
    clock.now += 59
    assert limiter.allowed("k", 3) is False
    assert 0 < limiter.retry_after("k", 3) <= 1.0
    clock.now += 1.5  # the first hit is now more than a minute old
    assert limiter.allowed("k", 3) is True


def test_a_refused_hit_is_not_counted(clock: Clock) -> None:
    limiter = SlidingWindowLimiter()
    assert limiter.allowed("k", 1)
    for _ in range(10):
        assert not limiter.allowed("k", 1)
    clock.now += 61
    assert limiter.allowed("k", 1)  # one hit in the window, not eleven


def test_retry_after_is_the_wait_for_the_oldest_hit(clock: Clock) -> None:
    limiter = SlidingWindowLimiter()
    limiter.allowed("k", 2)
    clock.now += 20
    limiter.allowed("k", 2)
    assert limiter.retry_after("k", 2) == pytest.approx(40.0)


def test_keys_are_independent_and_zero_is_off(clock: Clock) -> None:
    limiter = SlidingWindowLimiter()
    assert limiter.allowed("a", 1) and limiter.allowed("b", 1)
    assert not limiter.allowed("a", 1)
    assert all(limiter.allowed("c", 0) for _ in range(100))
    assert all(limiter.allowed("c", -5) for _ in range(100))
    assert limiter.retry_after("c", 0) == 0.0


def test_quiet_keys_are_dropped_as_the_table_grows(clock: Clock) -> None:
    limiter = SlidingWindowLimiter()
    limiter.PRUNE_ABOVE = limiter._prune_above = 10
    for i in range(10):
        limiter.allowed(f"old{i}", 5)
    clock.now += 120
    for i in range(5):
        limiter.allowed(f"new{i}", 5)
    assert set(limiter._calls) == {f"new{i}" for i in range(5)}


def test_the_ai_cloud_limit_behaves_as_before(clock: Clock) -> None:
    ai._cloud_limiter = SlidingWindowLimiter()
    assert [ai._cloud_allowed("u1", 2) for _ in range(3)] == [True, True, False]
    assert ai._cloud_allowed("u2", 2) is True  # per user
    assert ai._cloud_allowed("u1", 0) is True  # 0 = no limit
    clock.now += 61
    assert ai._cloud_allowed("u1", 2) is True
