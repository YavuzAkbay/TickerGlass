"""Each exchange's parser on recorded frames (tests/fixtures/orderflow/, live on 2026-12-31),
including which side every trade's aggressor was on, gaps, checksums and REST trades."""

import json
from typing import Any

import pytest
from orderflow_fake import FakeRest, fixture

from tickerglass_api.services.orderflow.book import Book, checksum_text
from tickerglass_api.services.orderflow.venues import VENUE_IDS, make_venues
from tickerglass_api.services.orderflow.venues.base import Pair, Resync, Unavailable, Venue

PAIRS = {
    "binance": Pair("BTC", "USDT", "BTCUSDT"),
    "coinbase": Pair("BTC", "USD", "BTC-USD"),
    "kraken": Pair("BTC", "USD", "XXBTZUSD"),
    "okx": Pair("BTC", "USDT", "BTC-USDT"),
    "bybit": Pair("BTC", "USDT", "BTCUSDT"),
    "bitstamp": Pair("BTC", "USD", "btcusd"),
}


def venue(name: str, send: Any = None) -> Venue:
    return make_venues(send)[name]


def test_binance_snapshot_sequencing_and_trade_side() -> None:
    frames = fixture("binance")
    feed = venue("binance").feed(PAIRS["binance"])
    first, second, third = frames["depth"]
    assert not feed.wants_snapshot()
    feed.handle(first)
    feed.handle(second)
    assert feed.wants_snapshot() and not feed.ready
    old = {"lastUpdateId": first["U"] - 1, "bids": [["1", "1"]], "asks": []}
    assert not feed.apply_snapshot(old)  # older than the first buffered event
    snapshot = {"lastUpdateId": first["U"], "bids": [["100", "1"]], "asks": [["60000", "2"]]}
    assert feed.apply_snapshot(snapshot) and feed.ready
    assert feed.book.bid_floor is None  # fewer than the limit: the whole side
    feed.handle(third)
    feed.handle(third)  # an old event is ignored
    with pytest.raises(Resync, match="gap"):
        feed.handle({**third, "U": third["u"] + 2, "u": third["u"] + 3})

    (trade,) = feed.handle(frames["trades"][0])
    assert trade.side == 1  # m false: the buyer took
    (trade,) = feed.handle({**frames["trades"][0], "m": True})
    assert trade.side == -1


def test_coinbase_book_sequence_and_maker_side() -> None:
    frames = fixture("coinbase")["frames"]
    feed = venue("coinbase").feed(PAIRS["coinbase"])
    assert [f["channel"] for f in feed.subscribe_frames()] == [
        "level2",
        "market_trades",
        "heartbeats",
    ]
    trades = [t for f in frames for t in feed.handle(f)]
    assert feed.ready and len(feed.book.bids) and len(feed.book.asks)
    assert not feed.book.crossed()
    raw = {
        t["trade_id"]: t["side"]
        for f in frames
        if f["channel"] == "market_trades"
        for e in f["events"]
        for t in e["trades"]
    }
    assert trades and {raw[t.id] for t in trades} == {"BUY", "SELL"}
    # `side` is the maker's: the aggressor is the other one.
    assert all(t.side == (-1 if raw[t.id] == "BUY" else 1) for t in trades)
    last = frames[-1]["sequence_num"]
    with pytest.raises(Resync, match="gap"):
        feed.handle({"channel": "heartbeats", "sequence_num": last + 2, "events": []})


def test_kraken_recorded_book_passes_its_checksums() -> None:
    frames = fixture("kraken")
    kraken = venue("kraken")
    feed = kraken.feed(PAIRS["kraken"])
    feed.handle(kraken.decode(frames["snapshot"]))
    for raw in frames["updates"]:
        feed.handle(kraken.decode(raw))  # every one carries a checksum
    assert feed.ready and not feed.book.crossed()

    bad = json.loads(frames["updates"][-1], parse_float=str)
    bad["data"][0]["checksum"] = 1
    with pytest.raises(Resync, match="checksum"):
        feed.handle(bad)

    (trade, *_) = feed.handle(kraken.decode(frames["trade"]))
    side = json.loads(frames["trade"])["data"][0]["side"]
    assert trade.side == (1 if side == "buy" else -1)
    sell = json.loads(frames["trade"].replace('"side":"buy"', '"side":"sell"'), parse_float=str)
    assert feed.handle(sell)[0].side == -1


def test_checksum_text_keeps_the_number_as_sent() -> None:
    assert checksum_text("45285.2") == "452852"
    assert checksum_text("0.00100000") == "100000"
    assert checksum_text("1.0E-7") == "10"


def test_okx_books_chain_by_sequence_and_trade_side() -> None:
    frames = fixture("okx")
    feed = venue("okx").feed(PAIRS["okx"])
    assert feed.handle(frames["ack"]) == []
    for frame in frames["books"]:
        feed.handle(frame)
    assert feed.ready
    (trade,) = feed.handle(frames["trade"])
    assert trade.side == (1 if frames["trade"]["data"][0]["side"] == "buy" else -1)
    buy = {**frames["trade"], "data": [{**frames["trade"]["data"][0], "side": "buy"}]}
    assert feed.handle(buy)[0].side == 1
    with pytest.raises(Resync, match="gap"):
        feed.handle(
            {
                "arg": {"channel": "books"},
                "action": "update",
                "data": [{"bids": [], "asks": [], "seqId": 2, "prevSeqId": 1}],
            }
        )
    with pytest.raises(Unavailable):
        feed.handle({"event": "error", "code": "60018"})
    assert venue("okx").decode("pong") is None


def test_bybit_deltas_count_up_and_trade_side() -> None:
    frames = fixture("bybit")
    feed = venue("bybit").feed(PAIRS["bybit"])
    for frame in frames["book"]:
        feed.handle(frame)
    assert feed.ready
    trades = [t for f in frames["trades"] for t in feed.handle(f)]
    raw = [r for f in frames["trades"] for r in f["data"]]
    assert [t.side for t in trades] == [1 if r["S"] == "Buy" else -1 for r in raw]
    last = frames["book"][-1]
    with pytest.raises(Resync, match="gap"):
        feed.handle({**last, "data": {**last["data"], "u": last["data"]["u"] + 2}})


def test_bitstamp_book_replaces_and_type_one_is_a_sell() -> None:
    frames = fixture("bitstamp")
    feed = venue("bitstamp").feed(PAIRS["bitstamp"])
    feed.handle(frames["book"])
    feed.handle(frames["book"])
    assert feed.ready and len(feed.book.bids) == 5
    for frame in frames["trades"]:
        (trade,) = feed.handle(frame)
        data = frame["data"]
        assert trade.side == (1 if data["type"] == 0 else -1)
        # The taker's order is the newer one.
        assert (data["buy_order_id"] > data["sell_order_id"]) == (trade.side == 1)
    with pytest.raises(Resync):
        feed.handle({"event": "bts:request_reconnect"})


@pytest.mark.parametrize("name", VENUE_IDS)
def test_recent_rest_trades_of_every_venue_have_the_right_side(name: str) -> None:
    body = fixture(name)["rest_trades"]

    def send(url: str, *_: Any, **__: Any) -> tuple[int, dict[str, str], bytes]:
        return 200, {}, json.dumps(body).encode()

    result = venue(name, send).recent_trades(PAIRS[name], 2_000_000_000_000, 2_000_000_000_000)
    rows: Any = {
        "binance": lambda: {str(r["a"]): -1 if r["m"] else 1 for r in body},
        "coinbase": lambda: {
            r["trade_id"]: -1 if r["side"] == "BUY" else 1 for r in body["trades"]
        },
        "kraken": lambda: {str(r[6]): 1 if r[3] == "b" else -1 for r in body["result"]["XXBTZUSD"]},
        "okx": lambda: {r["tradeId"]: 1 if r["side"] == "buy" else -1 for r in body["data"]},
        "bybit": lambda: {
            r["execId"]: 1 if r["side"] == "Buy" else -1 for r in body["result"]["list"]
        },
        "bitstamp": lambda: {r["tid"]: 1 if r["type"] == "0" else -1 for r in body},
    }[name]()
    assert {t.id: t.side for t in result.trades} == rows
    assert [t.time_ms for t in result.trades] == sorted(t.time_ms for t in result.trades)


@pytest.mark.parametrize("name", VENUE_IDS)
def test_markets_load(name: str) -> None:
    pairs = venue(name, FakeRest()).load_markets()
    assert ("ETH", "USD") in pairs


def test_book_side_set_truncate_and_reach() -> None:
    book = Book()
    book.load([(9, 1), (10, 1), (8, 1)], [(11, 1), (13, 1), (12, 1)])
    book.apply([(10, 0), (7, 2)], [(11.5, 1), (99, 0)])
    assert [p for p, _ in book.bids] == [9, 8, 7]
    assert [p for p, _ in book.asks] == [11, 11.5, 12, 13]
    book.capped(3)
    assert book.ask_ceiling == 12 and book.bid_floor == 7
    assert len(book.asks) == 3


def test_okx_quiet_and_sequence_reset_messages_keep_the_book() -> None:
    from tickerglass_api.services.orderflow.venues.okx import OkxFeed

    def message(action: str, prev: int, seq: int, size: str) -> dict[str, object]:
        data = {"bids": [["99", size]], "asks": [["101", "1"]], "prevSeqId": prev, "seqId": seq}
        return {"arg": {"channel": "books"}, "action": action, "data": [data]}

    feed = OkxFeed(Pair("BTC-USDT", "BTC", "USDT"))
    feed.handle(message("snapshot", -1, 10, "1"))
    feed.handle(message("update", 10, 15, "2"))
    feed.handle(message("update", 15, 15, "2"))  # nothing changed for a while
    feed.handle(message("update", 15, 3, "3"))  # maintenance: numbering starts over
    feed.handle(message("update", 3, 5, "4"))
    assert list(feed.book.bids) == [(99, 4)]
    with pytest.raises(Resync):
        feed.handle(message("update", 6, 7, "5"))


def test_bybit_takes_u_1_as_a_new_book() -> None:
    from tickerglass_api.services.orderflow.venues.bybit import BybitFeed

    def message(kind: str, u: int, price: str) -> dict[str, object]:
        data = {"b": [[price, "1"]], "a": [["101", "1"]], "u": u}
        return {"topic": "orderbook.200.BTCUSDT", "type": kind, "data": data}

    feed = BybitFeed(Pair("BTCUSDT", "BTC", "USDT"))
    feed.handle(message("snapshot", 500, "99"))
    feed.handle(message("delta", 1, "98"))
    assert list(feed.book.bids) == [(98, 1)]
    feed.handle(message("delta", 2, "97"))
    assert [p for p, _ in feed.book.bids] == [98, 97]
