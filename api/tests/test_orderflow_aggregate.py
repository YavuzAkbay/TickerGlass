"""One book out of several: conversion, grouping, crossed and unevenly deep books, `full` marks,
the imbalance range, and currency rates that go missing or stale."""

from typing import Any

import pytest
from orderflow_fake import FakeRest

from tickerglass_api.services.orderflow.aggregate import VenueBook, aggregate
from tickerglass_api.services.orderflow.book import Book
from tickerglass_api.services.orderflow.markets import choose_pair
from tickerglass_api.services.orderflow.rates import Rates


def book(
    bids: list[tuple[float, float]],
    asks: list[tuple[float, float]],
    floor: float | None = None,
    ceiling: float | None = None,
) -> Book:
    out = Book()
    out.load(bids, asks)
    out.bid_floor, out.ask_ceiling = floor, ceiling
    return out


def run(*venues: VenueBook, step: float = 1, levels: int = 10) -> dict[str, Any]:
    return aggregate(list(venues), step=step, levels=levels)


def test_rows_group_by_lower_edge_and_total_with_masks() -> None:
    a = VenueBook("a", book([(100.4, 1), (99.9, 2)], [(100.6, 3), (101.2, 4)]))
    b = VenueBook("b", book([(100.1, 5)], [(100.9, 1)]))
    out = run(a, b)
    assert out["venues"] == ["a", "b"]
    assert out["bids"] == [[100, 6, 3, 1], [99, 2, 1, 1]]
    assert out["asks"] == [[100, 4, 3, 1], [101, 4, 1, 1]]
    assert out["best"]["bid"] == {"price": 100.4, "size": 1, "venue": "a"}
    assert out["best"]["ask"] == {"price": 100.6, "size": 3, "venue": "a"}
    assert out["spread"] == {"value": 0.2, "venue": "a"}
    # 0.5% each side of 100.5: bids from 99.9975, asks up to 101.0025.
    assert out["share"] == {"a": pytest.approx(4 / 10), "b": pytest.approx(6 / 10)}


def test_crossed_venues_never_give_a_negative_spread() -> None:
    a = VenueBook("a", book([(105, 1)], [(106, 1)]))
    b = VenueBook("b", book([(100, 1)], [(101, 1)]))
    out = run(a, b)
    assert out["best"]["bid"]["price"] > out["best"]["ask"]["price"]
    assert out["spread"] == {"value": 1, "venue": "a"}
    crossed = VenueBook("c", book([(10, 1)], [(9, 1)]))
    assert run(crossed)["spread"]["value"] == 0


def test_uneven_depth_marks_rows_and_limits_imbalance() -> None:
    deep = VenueBook("deep", book([(99, 1), (98, 1), (90, 50)], [(101, 1), (102, 1), (110, 50)]))
    # Known only down to 99.6 and up to 100.4: narrower than 0.5% of the mid.
    shallow = VenueBook("shallow", book([(99.8, 3)], [(100.2, 1)], floor=99.6, ceiling=100.4))
    out = run(deep, shallow)
    assert [(r[0], r[3]) for r in out["bids"]] == [(99, 0), (98, 0), (90, 0)]
    assert [(r[0], r[3]) for r in out["asks"]] == [(100, 0), (101, 0), (102, 0), (110, 0)]
    assert out["imbalance"] == pytest.approx((3 - 1) / 4)
    assert out["share"] == {"deep": 0, "shallow": 1}
    alone = run(deep)
    assert [r[3] for r in alone["bids"]] == [1, 1, 1]


@pytest.mark.parametrize("ceiling", [None, 100.9])
def test_imbalance_and_share_do_not_follow_levels_or_step(ceiling: float | None) -> None:
    def venues() -> list[VenueBook]:
        bids = [(100 - i / 20, 1 + i % 7) for i in range(1, 300)]
        asks = [(100 + i / 20, 1 + i % 3) for i in range(1, 300)]
        return [
            VenueBook("a", book(bids, asks, ceiling=ceiling)),
            VenueBook("b", book(bids[:40], [(p, s * 2) for p, s in asks[:40]])),
        ]

    seen = [
        aggregate(venues(), step=step, levels=levels)
        for step in (0.05, 1, 5)
        for levels in (5, 25, 200)
    ]
    assert len({o["imbalance"] for o in seen}) == 1
    assert len({tuple(o["share"].values()) for o in seen}) == 1


def test_levels_cap_and_conversion_factor() -> None:
    usdt = VenueBook("u", book([(100, 1), (99, 1), (98, 1)], [(102, 1)]), factor=0.5)
    out = run(usdt, step=0.5, levels=2)
    assert [r[0] for r in out["bids"]] == [50, 49.5]
    assert out["asks"] == [[51, 1, 1, 1]]
    assert out["best"]["bid"]["price"] == 50 and out["spread"]["value"] == 1


def test_no_books_is_an_empty_frame() -> None:
    out = run()
    assert out["bids"] == [] and out["mid"] is None and out["spread"] is None
    assert out["imbalance"] is None and out["share"] == {}


def test_automatic_step_and_offered_steps() -> None:
    out = aggregate([VenueBook("a", book([(50000, 1)], [(50001, 1)]))], step=None, levels=5)
    assert out["step"] == 5 and 5 in out["steps"] and out["steps"] == sorted(out["steps"])


def test_rates_missing_and_stale_give_no_factor() -> None:
    now = [0.0]
    rates = Rates(FakeRest(), lambda: now[0])
    assert rates.factor("USD", "USD") == 1 and rates.factor("EUR", "EUR") == 1
    assert rates.factor("USDT", "USDT") == 1  # same quote needs no rate
    assert rates.factor("USDT", "USD") is None
    rates.set("USDT", 0.99)
    assert rates.factor("USDT", "USD") == 0.99
    assert rates.factor("USD", "USDT") == pytest.approx(1 / 0.99)
    now[0] = 121
    assert rates.factor("USDT", "USD") is None


async def _refresh(rates: Rates) -> None:
    await rates.refresh()


def test_rates_come_from_krakens_ticker() -> None:
    import asyncio

    rest = FakeRest()
    rest.rate = 0.998
    rates = Rates(rest)
    asyncio.run(_refresh(rates))
    assert rates.usd("USDC") == pytest.approx(0.998)


def test_pair_preference() -> None:
    pairs = {("BTC", "USDT"): "t", ("BTC", "USDC"): "c", ("BTC", "EUR"): "e"}
    assert choose_pair(pairs, "BTC", "USD").id == "t"  # type: ignore[union-attr]
    assert choose_pair(pairs, "BTC", "USDC").id == "c"  # type: ignore[union-attr]
    assert choose_pair(pairs, "BTC", "EUR").id == "e"  # type: ignore[union-attr]
    assert choose_pair(pairs, "BTC", "GBP") is None


@pytest.mark.parametrize(("venue", "quote"), [("binance", "USDT"), ("bybit", "USDT")])
def test_side_market_usd_pairs_come_last(venue: str, quote: str) -> None:
    pairs = {("BTC", "USD"): "usd", ("BTC", "USDT"): "usdt"}
    assert choose_pair(pairs, "BTC", "USD", venue).quote == quote  # type: ignore[union-attr]
    assert choose_pair(pairs, "BTC", "USD", "coinbase").quote == "USD"  # type: ignore[union-attr]
    assert choose_pair({("BTC", "USD"): "usd"}, "BTC", "USD", venue).id == "usd"  # type: ignore[union-attr]


def test_grouped_sums_match_a_level_by_level_walk() -> None:
    import random

    from tickerglass_api.services.orderflow.types import bucket

    rng = random.Random(7)
    for step, factor in ((0.1, 1.0), (0.5, 0.99887), (5, 1.00012), (0.01, 1.0)):
        levels = [(round(rng.uniform(90, 110), 2), rng.random()) for _ in range(400)]
        side_book = book([p for p in levels if p[0] < 100], [p for p in levels if p[0] >= 100])
        for side in (side_book.bids, side_book.asks):
            expected: dict[int, float] = {}
            for price, size in side:
                index = bucket(price * factor, step)
                if index not in expected and len(expected) == 25:
                    break
                expected[index] = expected.get(index, 0) + size
            got = dict(side.groups(step, factor, 25))
            assert list(got) == list(expected)
            assert got == pytest.approx(expected)
        assert side_book.bids.size_to(95) == pytest.approx(
            sum(s for p, s in side_book.bids if p >= 95)
        )
        assert side_book.asks.size_to(105) == pytest.approx(
            sum(s for p, s in side_book.asks if p <= 105)
        )
