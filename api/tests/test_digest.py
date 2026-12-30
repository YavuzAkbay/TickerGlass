"""Daily digest (docs/digest.md): the pure builder, the schedule, the job (idempotency, per-owner
isolation), delivery through the alert outbox, the AI summary and the routes."""

import asyncio
import threading
import time
from collections.abc import Callable, Iterator
from datetime import UTC, date, datetime, timedelta
from pathlib import Path
from typing import Any
from zoneinfo import ZoneInfo

import pytest
from alembic import command
from alembic.config import Config
from fastapi.testclient import TestClient
from multiuser import Multi, _build, owner_id, system_maker
from sqlalchemy import Engine, delete, func, select
from sqlalchemy.orm import Session
from test_notifications import FakeNet, net, settings  # noqa: F401

from tickerglass_api import db
from tickerglass_api import models as m
from tickerglass_api.ai.base import AiUnavailable, ModelInfo
from tickerglass_api.ai.config import AiRuntime
from tickerglass_api.ai.demo import DemoBackend
from tickerglass_api.db import make_engine, run_migrations
from tickerglass_api.notifications.dispatcher import Dispatcher
from tickerglass_api.ownership import scope_to_owner
from tickerglass_api.services.digest import gather as gather_mod
from tickerglass_api.services.digest.build import (
    BreadthLine,
    DigestData,
    Move,
    build_digest,
)
from tickerglass_api.services.digest.job import DigestJob
from tickerglass_api.services.digest.prefs import DigestPrefs, Sections
from tickerglass_api.services.digest.render.text import MAX_BODY
from tickerglass_api.services.digest.schedule import (
    close_day,
    next_preopen,
    preopen_day,
    preopen_due,
)
from tickerglass_api.services.digest.summary import summarize

NY = ZoneInfo("America/New_York")
CLOSE_DAY = date(2026, 12, 16)  # Wednesday
PREOPEN_DAY = date(2026, 12, 17)
NOW = datetime(2026, 12, 16, 22, 30, tzinfo=UTC)  # 17:30 New York, after the close

# ------------------------------------------------------------------ builder


def sample_data(edition: str = "close") -> DigestData:
    return DigestData(
        edition=edition,  # type: ignore[arg-type]
        day=CLOSE_DAY,
        breadth=BreadthLine(CLOSE_DAY, 62.4, 58.1, 310, 190, 24, 6, 12.34),
        indexes=[Move("SPY", 0.45), Move("QQQ", 0.8), Move("IWM", -0.1)],
        up=[Move("NVDA", 4.2), Move("AAPL", 2.1)],
        down=[Move("TSLA", -3.5)],
        highs=["NVDA", "AAPL"],
        lows=["XYZ"],
        earnings=["AMD", "NKE"],
        earnings_day=date(2026, 12, 17),
        alert_total=2,
        alert_lines=["AAPL > 200 · AAPL: AAPL crossed 200.00", "RSI low · XYZ: RSI 28"],
        holdings=[Move("AAPL", 2.1), Move("MSFT", -0.4)],
    )


def test_builder_all_sections_sample() -> None:
    built = build_digest(sample_data())
    assert built.subject == (
        "Market close · Wed 16 Dec: S&P 500 +0.45%, 310 stocks rose and 190 fell"
    )
    body = built.body
    print(body)  # the sample quoted in the docs
    assert body.startswith("Market close · Wed 16 Dec 2026\n\nS&P 500 +0.45%, 310 stocks")
    assert "Rising / falling: 310 / 190\nAbove 50-day average: 62%" in body
    assert "McClellan oscillator: +12.3" in body
    assert "S&P 500 (SPY) +0.45%\nNasdaq 100 (QQQ) +0.80%\nRussell 2000 (IWM) -0.10%" in body
    assert "Stocks and ETFs\nNVDA +4.20%\nAAPL +2.10%\nTSLA -3.50%" in body
    assert "New highs (2): NVDA, AAPL" in body and "New lows (1): XYZ" in body
    assert "Earnings next trading day (Thu 17 Dec)\nAMD, NKE\nDates may be estimates" in body
    assert "Alerts since the last digest (2)" in body
    # Holdings only with the section on (the default is off)
    assert "Holdings" not in body
    assert set(built.sections) == {"market", "movers", "highs", "earnings", "alerts"}
    on = build_digest(sample_data(), Sections(holdings=True))
    assert "Holdings\nAAPL +2.10%\nMSFT -0.40%" in on.body


def test_builder_skips_empty_and_disabled_sections() -> None:
    data = DigestData(edition="preopen", day=PREOPEN_DAY, up=[Move("AAPL", 1.0)])
    built = build_digest(data)
    assert built.subject == "Before the open · Thu 17 Dec"
    assert "S&P" not in built.body and "Earnings" not in built.body
    assert built.sections == {"movers": 1}
    assert "Watchlist" in built.body
    off = build_digest(data, Sections(movers=False))
    assert off.body.endswith("Nothing to report.") and off.sections == {}


def test_builder_empty_digest() -> None:
    built = build_digest(DigestData(edition="close", day=CLOSE_DAY))
    assert built.body == "Market close · Wed 16 Dec 2026\n\nNothing to report."


def test_builder_summary_comes_first() -> None:
    data = sample_data()
    data.summary = "  A calm day.  "
    lines = build_digest(data).body.split("\n\n")
    assert lines[2] == "A calm day."  # after the heading and the headline


def test_builder_caps_the_text_with_more_counts() -> None:
    data = sample_data()
    data.highs = [f"SYM{i:03d}" for i in range(400)]
    data.lows = [f"LOW{i:03d}" for i in range(400)]
    data.earnings = [f"ERN{i:03d}" for i in range(400)]
    data.alert_total = 300
    data.alert_lines = [f"alert {i} " + "x" * 150 for i in range(10)]
    built = build_digest(data, Sections(holdings=True))
    assert len(built.body) <= MAX_BODY
    assert "… " in built.body and " more" in built.body
    # The cap list shows how many it dropped: 400 names, 20 shown at most -> 380+ more.
    assert "New highs (400):" in built.body
    assert "more" in built.body.split("New highs (400):")[1].split("\n")[0]
    assert "Alerts since the last digest (300)" in built.body


def test_builder_cut_alert_lines_report_the_rest() -> None:
    data = DigestData(
        edition="close",
        day=CLOSE_DAY,
        alert_total=25,
        alert_lines=[f"a{i}" for i in range(10)],
    )
    assert "… 15 more" in build_digest(data).body


# ----------------------------------------------------------------- schedule


def utc(y: int, mo: int, d: int, h: int, mi: int = 0) -> datetime:
    return datetime(y, mo, d, h, mi, tzinfo=UTC)


def test_preopen_due_window_and_trading_days() -> None:
    at = "08:30"
    # Thursday 17 Dec 2026, 08:30 EST = 13:30 UTC
    assert preopen_due(utc(2026, 12, 17, 13, 29), at, NY, []) is None
    assert preopen_due(utc(2026, 12, 17, 13, 30), at, NY, []) == PREOPEN_DAY
    assert preopen_due(utc(2026, 12, 17, 16, 29), at, NY, []) == PREOPEN_DAY
    assert preopen_due(utc(2026, 12, 17, 16, 30), at, NY, []) is None  # 3 h grace is over
    assert preopen_due(utc(2026, 12, 19, 14), at, NY, []) is None  # Saturday
    assert preopen_due(utc(2026, 12, 25, 14), at, NY, []) is None  # Christmas
    assert preopen_due(utc(2026, 11, 26, 14), at, NY, []) is None  # Thanksgiving
    extra = [date(2026, 12, 18)]  # one-off closure from the settings
    assert preopen_due(utc(2026, 12, 18, 14), at, NY, extra) is None


def test_preopen_due_follows_daylight_saving() -> None:
    # US clocks went forward on 8 Mar 2026: 08:30 is 12:30 UTC from Monday the 9th, 13:30 before.
    assert preopen_due(utc(2026, 3, 6, 13, 30), "08:30", NY, []) == date(2026, 3, 6)
    assert preopen_due(utc(2026, 3, 6, 12, 30), "08:30", NY, []) is None
    assert preopen_due(utc(2026, 3, 9, 12, 30), "08:30", NY, []) == date(2026, 3, 9)
    assert preopen_due(utc(2026, 3, 9, 12, 29), "08:30", NY, []) is None
    # Back on 1 Nov 2026.
    assert preopen_due(utc(2026, 11, 2, 13, 30), "08:30", NY, []) == date(2026, 11, 2)
    assert preopen_due(utc(2026, 11, 2, 12, 30), "08:30", NY, []) is None


def test_close_and_preopen_day_of_now() -> None:
    assert close_day(utc(2026, 12, 16, 22), NY, []) == CLOSE_DAY  # 17:00, after 16:00
    assert close_day(utc(2026, 12, 16, 20), NY, []) == date(2026, 12, 15)  # 15:00, before
    assert close_day(utc(2026, 12, 19, 15), NY, []) == date(2026, 12, 18)  # Saturday
    # Christmas Eve closes at 13:00.
    assert close_day(utc(2026, 12, 24, 18, 30), NY, []) == date(2026, 12, 24)
    assert close_day(utc(2026, 12, 24, 17, 30), NY, []) == date(2026, 12, 23)
    assert preopen_day(utc(2026, 12, 19, 15), NY, []) == date(2026, 12, 21)
    assert preopen_day(utc(2026, 12, 17, 15), NY, []) == PREOPEN_DAY


# ---------------------------------------------------------------- the job


@pytest.fixture
def engine(tmp_path: Path) -> Iterator[Engine]:
    url = f"sqlite:///{tmp_path}/d.db"
    run_migrations(url)
    eng = make_engine(url)
    yield eng
    eng.dispose()


def make_user(engine: Engine, name: str) -> str:
    with Session(engine) as s:
        s.add(m.User(id=name.ljust(32, "0"), name=name, role="user", created_at=NOW))
        s.commit()
    return name.ljust(32, "0")


def put_prefs(engine: Engine, owner: str, **kw: Any) -> DigestPrefs:
    prefs = DigestPrefs(**kw)
    with Session(engine) as s:
        scope_to_owner(s, owner)
        s.add(m.Setting(key="digest", value=prefs.model_dump(by_alias=True), updated_at=NOW))
        s.commit()
    return prefs


def watch(engine: Engine, owner: str, symbols: list[str], name: str = "W") -> str:
    with Session(engine) as s:
        scope_to_owner(s, owner)
        wid = f"w-{owner[:4]}-{name}"
        s.add(
            m.Watchlist(
                id=wid,
                name=name,
                items=[{"type": "symbol", "symbol": x} for x in symbols],
                revision=1,
                created_at=NOW,
                updated_at=NOW,
            )
        )
        s.commit()
    return wid


def hold(engine: Engine, owner: str, symbol: str, buy: float, sell: float = 0.0) -> None:
    with Session(engine) as s:
        scope_to_owner(s, owner)
        s.add(
            m.Portfolio(
                id="p" + owner[:4],
                name="P",
                base_currency="USD",
                cost_method="fifo",
                revision=1,
                created_at=NOW,
                updated_at=NOW,
            )
        )
        s.flush()
        for seq, (kind, qty) in enumerate([("buy", buy), ("sell", sell)], 1):
            if qty:
                s.add(
                    m.PortfolioTransaction(
                        id=f"t{owner[:4]}{seq}",
                        portfolio_id="p" + owner[:4],
                        seq=seq,
                        kind=kind,
                        time=NOW,
                        symbol=symbol,
                        quantity=qty,
                        price=1.0,
                        fee=0.0,
                        currency="USD",
                        source="manual",
                        revision=1,
                        created_at=NOW,
                        updated_at=NOW,
                    )
                )
        s.commit()


def snap(engine: Engine, symbol: str, day: date = CLOSE_DAY, **kw: Any) -> None:
    with Session(engine) as s:
        s.merge(
            m.ScreenerSnapshot(
                symbol=symbol,
                provider="demo",
                as_of_date=day,
                bar_ts=0,
                computed_at=NOW,
                bars_count=250,
                **kw,
            )
        )
        s.commit()


def seed_market(engine: Engine) -> None:
    for sym, chg in (("SPY", 0.45), ("QQQ", 0.8), ("IWM", -0.1)):
        snap(engine, sym, chg1d_pct=chg)
    snap(engine, "NVDA", chg1d_pct=4.2, new_hi52=True, gap_pct=2.0)
    snap(engine, "AAPL", chg1d_pct=-1.5, gap_pct=0.2)
    snap(engine, "TSLA", chg1d_pct=-3.5, new_lo52=True)
    snap(engine, "OLD", day=date(2026, 12, 10), chg1d_pct=9.0, new_hi52=True)  # stale
    with Session(engine) as s:
        for i in range(45):
            day = CLOSE_DAY - timedelta(days=44 - i)
            s.add(
                m.BreadthDaily(
                    universe="SP500",
                    day=day,
                    members=500,
                    adv=300 + i,
                    dec=200 - i,
                    unch=0,
                    above20=250,
                    above50=310,
                    above200=290,
                    n20=500,
                    n50=500,
                    n200=500,
                    highs=24,
                    lows=6,
                    n52=500,
                    computed_at=NOW,
                )
            )
        s.add(
            m.ScreenerSymbol(
                symbol="AMD",
                cls="stocks",
                name="AMD",
                grp="Tech",
                rank=1,
                source="bundled",
                updated_at=NOW,
            )
        )
        s.add(
            m.ScreenerFundamental(
                symbol="AMD",
                provider="demo",
                next_earnings_ts=int(datetime(2026, 12, 17, 21, tzinfo=UTC).timestamp()),
            )
        )
        s.commit()


def job(engine: Engine, **kw: Any) -> DigestJob:
    cfg = settings(ntfy_url="https://ntfy.example/t", **kw.pop("cfg", {}))
    return DigestJob(engine, cfg, now=lambda: NOW, **kw)


def digests(engine: Engine) -> list[m.Digest]:
    with system_maker(engine)() as s:
        return list(s.scalars(select(m.Digest).order_by(m.Digest.id)))


def deliveries(engine: Engine) -> list[m.AlertDelivery]:
    with system_maker(engine)() as s:
        return list(s.scalars(select(m.AlertDelivery).order_by(m.AlertDelivery.id)))


def test_close_digest_content_idempotency_and_delivery(
    engine: Engine,
    net: FakeNet,  # noqa: F811
) -> None:
    alice = owner_id(engine)
    seed_market(engine)
    watch(engine, alice, ["NVDA", "AAPL", "TSLA", "OLD", "AMD"])
    hold(engine, alice, "AAPL", 10, 4)
    put_prefs(engine, alice, close=True, channels=["ntfy"])
    with Session(engine) as s:
        scope_to_owner(s, alice)
        s.add(
            m.AlertLog(
                owner_id=alice,
                fire_id="f1",
                alert_id=None,
                alert_name="NVDA > 200",
                symbol="NVDA",
                interval="1D",
                kind="fired",
                fired_at=NOW - timedelta(hours=2),
                bar_time=0,
                message="NVDA crossed 200",
                values={},
                delayed=False,
                final=False,
                read=False,
            )
        )
        s.commit()

    j = job(engine)
    assert j.run_edition("close", CLOSE_DAY) == 1
    [d] = digests(engine)
    body = d.body
    print("\n" + body)
    assert d.edition == "close" and d.day == CLOSE_DAY and d.status == "queued"
    assert "Above 50-day average: 62%" in body and "S&P 500 (SPY) +0.45%" in body
    assert "NVDA +4.20%\nTSLA -3.50%\nAAPL -1.50%" in body
    assert "New highs (1): NVDA" in body and "New lows (1): TSLA" in body
    assert "OLD" not in body  # a stale snapshot is never news
    assert "AMD" in body and "Earnings next trading day (Thu 17 Dec" in body
    assert "NVDA > 200: NVDA crossed 200" in body
    assert "Holdings" not in body  # off by default
    assert d.alert_cursor > 0
    [dl] = deliveries(engine)
    assert dl.digest_id == d.id and dl.log_id is None and dl.channel == "ntfy"
    assert dl.status == "pending"

    # A restart or a re-run does not send it twice.
    assert j.run_edition("close", CLOSE_DAY) == 0
    assert len(digests(engine)) == 1 and len(deliveries(engine)) == 1

    # The dispatcher sends it through the alert outbox.
    disp = Dispatcher(system_maker(engine), settings(ntfy_url="https://ntfy.example/t"))
    assert asyncio.run(disp.process_due(NOW)) == 1
    assert net.last.full_url.startswith("https://ntfy.example/")
    assert deliveries(engine)[0].status == "sent"
    sent = net.body()
    assert sent["title"] == "Market close · Wed 16 Dec 2026"
    assert "🟢 NVDA +4.20%\n🔴 TSLA -3.50%" in sent["message"]

    # The next digest only counts alerts after the previous one's cursor.
    put = j.send_one(alice, DigestPrefs(close=True, preopen=True), "preopen", PREOPEN_DAY)
    assert put is not None
    assert "Alerts since" not in put.body
    assert "Largest gaps\nNVDA +2.00%" in put.body  # gaps >= 1% from the fresh snapshot


def test_holdings_section_when_enabled(engine: Engine) -> None:
    alice = owner_id(engine)
    seed_market(engine)
    hold(engine, alice, "AAPL", 10, 4)
    j = job(engine)
    prefs = DigestPrefs(close=True, channels=["ntfy"], sections=Sections(holdings=True))
    row = j.send_one(alice, prefs, "close", CLOSE_DAY)
    assert row is not None and "Holdings\nAAPL -1.50%" in row.body


def test_sold_out_positions_are_not_holdings(engine: Engine) -> None:
    alice = owner_id(engine)
    seed_market(engine)
    hold(engine, alice, "AAPL", 10, 10)
    with Session(engine) as s:
        scope_to_owner(s, alice)
        assert gather_mod.held_symbols(s) == []


def test_stale_snapshots_leave_preopen_movers_out(engine: Engine) -> None:
    alice = owner_id(engine)
    seed_market(engine)
    watch(engine, alice, ["NVDA"])
    # Pre-open of Monday 21 Dec reports on Friday 18 Dec: the Wednesday snapshots are stale.
    row = job(engine).send_one(
        alice,
        DigestPrefs(preopen=True, channels=["ntfy"]),
        "preopen",
        date(2026, 12, 21),
    )
    assert row is not None and "NVDA" not in row.body and "Nothing to report" in row.body


def test_users_are_isolated_and_one_failure_does_not_stop_the_rest(
    engine: Engine, monkeypatch: pytest.MonkeyPatch
) -> None:
    alice, bob, carol = owner_id(engine), make_user(engine, "bob"), make_user(engine, "carol")
    seed_market(engine)
    watch(engine, alice, ["NVDA"])
    watch(engine, bob, ["TSLA"])
    watch(engine, carol, ["AAPL"])
    for who in (alice, bob, carol):
        put_prefs(engine, who, close=True, channels=["ntfy"])
    with Session(engine) as s:
        scope_to_owner(s, alice)
        s.add(
            m.AlertLog(
                owner_id=alice,
                fire_id="fa",
                alert_name="Alice only",
                symbol="NVDA",
                interval="1D",
                kind="fired",
                fired_at=NOW - timedelta(hours=1),
                bar_time=0,
                message="private",
                values={},
                delayed=False,
                final=False,
                read=False,
            )
        )
        s.commit()
    real = gather_mod.gather

    def flaky(session: Session, *a: Any, **kw: Any) -> Any:
        if next(iter(session.info.values())) == bob:
            raise RuntimeError("boom")
        return real(session, *a, **kw)

    monkeypatch.setattr("tickerglass_api.services.digest.job.gather", flaky)
    assert job(engine).run_edition("close", CLOSE_DAY) == 2
    by_owner = {d.owner_id: d for d in digests(engine)}
    assert set(by_owner) == {alice, carol}
    assert "NVDA +4.20%" in by_owner[alice].body and "Alice only" in by_owner[alice].body
    assert "TSLA" not in by_owner[alice].body
    assert "AAPL -1.50%" in by_owner[carol].body
    assert "NVDA" not in by_owner[carol].body and "Alice only" not in by_owner[carol].body
    # Bob's failure is retried by the next pass (nothing stored for him).
    monkeypatch.setattr("tickerglass_api.services.digest.job.gather", real)
    assert job(engine).run_edition("close", CLOSE_DAY) == 1


def test_disabled_users_and_off_editions_get_nothing(engine: Engine) -> None:
    alice, bob = owner_id(engine), make_user(engine, "bob")
    put_prefs(engine, alice, close=False, preopen=True, channels=["ntfy"])
    put_prefs(engine, bob, close=True, channels=["ntfy"])
    with Session(engine) as s:
        user = s.get(m.User, bob)
        assert user is not None
        user.disabled = True
        s.commit()
    assert job(engine).run_edition("close", CLOSE_DAY) == 0
    assert digests(engine) == []


def test_preopen_tick_sends_only_when_due(engine: Engine) -> None:
    alice = owner_id(engine)
    put_prefs(engine, alice, preopen=True, channels=["ntfy"], preopen_time="08:30")
    j = job(engine)
    assert j.preopen_tick(utc(2026, 12, 17, 13, 0)) == 0  # 08:00
    assert j.preopen_tick(utc(2026, 12, 17, 13, 30)) == 1
    assert j.preopen_tick(utc(2026, 12, 17, 13, 31)) == 0  # already stored
    assert j.preopen_tick(utc(2026, 12, 19, 14)) == 0  # Saturday
    [d] = digests(engine)
    assert d.edition == "preopen" and d.day == PREOPEN_DAY


def test_on_snapshot_runs_close_for_done_and_partial_only(engine: Engine) -> None:
    alice = owner_id(engine)
    put_prefs(engine, alice, close=True, channels=["ntfy"])
    j = job(engine)
    asyncio.run(j.on_snapshot(CLOSE_DAY, "aborted"))
    assert digests(engine) == []
    asyncio.run(j.on_snapshot(date(2026, 11, 1), "done"))  # an old date is no news
    assert digests(engine) == []
    asyncio.run(j.on_snapshot(CLOSE_DAY, "partial"))
    assert [d.day for d in digests(engine)] == [CLOSE_DAY]


def test_lease_held_elsewhere_skips_the_pass(engine: Engine) -> None:
    from tickerglass_api.services.screener.lease import Lease

    alice = owner_id(engine)
    put_prefs(engine, alice, close=True, channels=["ntfy"])
    assert Lease(engine, "digest", owner="other").acquire(NOW)
    assert job(engine).run_edition("close", CLOSE_DAY) == 0


def test_no_channel_is_stored_as_nochannel(engine: Engine) -> None:
    alice = owner_id(engine)
    j = DigestJob(engine, settings(), now=lambda: NOW)  # no instance channel configured
    row = j.send_one(
        alice, DigestPrefs(close=True, channels=["telegram"]), "close", CLOSE_DAY, replace=True
    )
    assert row is not None and row.status == "nochannel"
    [dl] = deliveries(engine)
    assert dl.status == "failed" and dl.last_error == "not configured"


# ------------------------------------------------------ webhook SSRF guard


def test_personal_webhook_is_ssrf_checked_when_queued_and_when_sent(
    engine: Engine,
    net: FakeNet,  # noqa: F811
    fake_dns: dict[str, list[str]],  # noqa: F811
) -> None:
    alice = owner_id(engine)
    fake_dns["evil.example"] = ["10.0.0.5"]
    j = job(engine)
    bad = DigestPrefs(close=True, webhook_url="http://evil.example/hook")
    row = j.send_one(alice, bad, "close", CLOSE_DAY, replace=True)
    assert row is not None and row.status == "nochannel"
    [dl] = deliveries(engine)
    assert dl.status == "failed" and "destination not allowed" in (dl.last_error or "")
    assert net.requests == []

    # A host that turns private after queueing is still refused when sent (DNS rebind).
    fake_dns["later.example"] = ["93.184.216.34"]
    good = DigestPrefs(close=True, webhook_url="https://later.example/h")
    row = j.send_one(alice, good, "close", date(2026, 12, 15), replace=True)
    assert row is not None and row.status == "queued"
    fake_dns["later.example"] = ["192.168.1.9"]
    disp = Dispatcher(system_maker(engine), settings())
    asyncio.run(disp.process_due(NOW))
    sent = [d for d in deliveries(engine) if d.target == "https://later.example/h"]
    assert sent[0].status == "failed" and net.requests == []

    fake_dns["later.example"] = ["93.184.216.34"]
    row = j.send_one(alice, good, "close", CLOSE_DAY, replace=True)
    asyncio.run(disp.process_due(NOW))
    assert net.last.full_url == "https://later.example/h"
    assert net.body()["digest"] == {"edition": "close", "day": "2026-12-16"}
    assert net.body()["message"].startswith("Market close")


# ----------------------------------------------------------------- AI summary


def runtime_for(backend: Any, default: str | None = None) -> AiRuntime:
    return AiRuntime(backend, "env", default)


def test_ai_summary_goes_on_top(engine: Engine) -> None:
    alice = owner_id(engine)
    seed_market(engine)
    watch(engine, alice, ["NVDA"])
    j = job(engine, ai_runtime=lambda: runtime_for(DemoBackend()))
    row = j.send_one(alice, DigestPrefs(close=True, ai=True, channels=["ntfy"]), "close", CLOSE_DAY)
    assert row is not None
    first_block = row.body.split("\n\n")[2]
    assert not first_block.startswith(("Market", "Watchlist"))  # the summary, then sections


class BrokenBackend:
    id = "broken"

    def list_models(self) -> list[ModelInfo]:
        return [ModelInfo(name="x", vision=False)]

    def open_chat(self, *a: Any, **k: Any) -> Any:
        raise AiUnavailable("down")


class CloudBackend(DemoBackend):
    def list_models(self) -> list[ModelInfo]:
        return [ModelInfo(name="demo-text", vision=False, cloud=True)]


def test_ai_failure_gives_a_digest_without_summary() -> None:
    cfg = settings()
    assert (
        summarize(runtime_for(BrokenBackend()), cfg, "u", "text", cloud_allowed=lambda *_: True)
        is None
    )
    assert summarize(runtime_for(None), cfg, "u", "text", cloud_allowed=lambda *_: True) is None


def test_ai_cloud_rate_limit_is_respected() -> None:
    cfg = settings()
    calls: list[tuple[str, int]] = []

    def denied(owner: str, limit: int) -> bool:
        calls.append((owner, limit))
        return False

    assert summarize(runtime_for(CloudBackend()), cfg, "u1", "t", cloud_allowed=denied) is None
    assert calls == [("u1", cfg.ai_cloud_rate_per_min)]
    assert summarize(runtime_for(CloudBackend()), cfg, "u1", "t", cloud_allowed=lambda *_: True)


# ------------------------------------------------------------------- routes


@pytest.fixture
def multi_ntfy(make_client: Callable[..., TestClient], net: FakeNet) -> Multi:  # noqa: F811
    # `net`: the app's dispatcher delivers to the fake, never over the network.
    return _build(make_client, ntfy_url="https://ntfy.example/t")


def test_prefs_roundtrip_and_validation(multi_ntfy: Multi) -> None:
    alice = multi_ntfy.alice
    default = alice.get("/api/digest/prefs").json()
    assert default["close"] is False and default["preopen"] is False
    assert default["preopenTime"] == "08:30" and default["sections"]["holdings"] is False
    want = {**default, "close": True, "channels": ["ntfy"], "preopenTime": "07:45"}
    assert alice.put("/api/digest/prefs", json=want).status_code == 200
    assert alice.get("/api/digest/prefs").json() == want
    assert multi_ntfy.bob.get("/api/digest/prefs").json()["close"] is False  # per user
    for bad in (
        {**want, "channels": ["carrier-pigeon"]},
        {**want, "preopenTime": "25:00"},
        {**want, "webhookUrl": "ftp://x"},
        {**want, "surprise": 1},
    ):
        assert alice.put("/api/digest/prefs", json=bad).status_code == 422


def test_prefs_refuse_a_private_webhook(multi_ntfy: Multi, fake_dns: dict[str, list[str]]) -> None:
    fake_dns["lan.example"] = ["192.168.0.4"]
    body = {"webhookUrl": "http://lan.example/hook"}
    res = multi_ntfy.alice.put("/api/digest/prefs", json=body)
    assert res.status_code == 422 and "webhookUrl" in res.text
    ok = multi_ntfy.alice.put("/api/digest/prefs", json={"webhookUrl": "https://pub.example/h"})
    assert ok.status_code == 200


def test_preview_stores_nothing_and_send_now_is_limited(multi_ntfy: Multi) -> None:
    alice, bob = multi_ntfy.alice, multi_ntfy.bob
    pre = alice.post("/api/digest/preview?edition=close")
    assert pre.status_code == 200
    out = pre.json()
    assert out["subject"].startswith("Market close · ") and "body" in out
    assert alice.get("/api/digest/history").json() == []

    # No channel chosen: nothing to send to.
    assert alice.post("/api/digest/send-now?edition=close").status_code == 400
    alice.put("/api/digest/prefs", json={"channels": ["ntfy"]})
    sent = alice.post("/api/digest/send-now?edition=preopen")
    assert sent.status_code == 200, sent.text
    assert sent.json()["status"] == "queued"
    assert sent.json()["deliveries"][0]["channel"] == "ntfy"
    again = alice.post("/api/digest/send-now?edition=preopen")
    assert again.status_code == 429 and "Retry-After" in again.headers

    [one] = alice.get("/api/digest/history").json()
    assert one["edition"] == "preopen" and one["id"] == sent.json()["id"]
    assert bob.get("/api/digest/history").json() == []  # your own digests only
    assert alice.post("/api/digest/preview?edition=nope").status_code == 422


def test_digest_routes_need_a_signed_in_user(multi_ntfy: Multi) -> None:
    anon = multi_ntfy.new_client()
    assert anon.get("/api/digest/prefs").status_code == 401
    assert anon.post("/api/digest/send-now?edition=close").status_code == 401


def test_digest_tables_follow_the_user(multi_ntfy: Multi, make_client: Any) -> None:
    alice = multi_ntfy.alice
    alice.put("/api/digest/prefs", json={"channels": ["ntfy"]})
    alice.post("/api/digest/send-now?edition=close")
    engine = multi_ntfy.root.app.state.engine  # type: ignore[attr-defined]
    assert len(digests(engine)) == 1
    assert multi_ntfy.owner.delete(f"/api/users/{multi_ntfy.ids['alice']}").status_code in (
        200,
        204,
    )
    assert digests(engine) == []
    assert [d for d in deliveries(engine) if d.digest_id is not None] == []


# ------------------------------------------- empty, cursor, partial, privacy, lease


def fire_alert(engine: Engine, owner: str, fid: str, name: str, at: datetime) -> None:
    with Session(engine) as s:
        scope_to_owner(s, owner)
        s.add(
            m.AlertLog(
                owner_id=owner,
                fire_id=fid,
                alert_name=name,
                symbol="NVDA",
                interval="1D",
                kind="fired",
                fired_at=at,
                bar_time=0,
                message=name,
                values={},
                delayed=False,
                final=False,
                read=False,
            )
        )
        s.commit()


def test_scheduled_empty_digest_is_stored_but_not_sent(engine: Engine) -> None:
    alice = owner_id(engine)
    put_prefs(engine, alice, close=True, channels=["ntfy"])
    j = job(engine)
    assert j.run_edition("close", CLOSE_DAY) == 1
    [d] = digests(engine)
    assert d.status == "empty" and "Nothing to report" in d.body
    assert deliveries(engine) == []
    # Send now still sends it.
    row = j.send_one(alice, DigestPrefs(channels=["ntfy"]), "close", CLOSE_DAY, replace=True)
    assert row is not None and row.status == "queued"
    assert [x.status for x in deliveries(engine)] == ["pending"]


def test_preview_and_send_now_cursor_excludes_the_replaced_digest(engine: Engine) -> None:
    alice = owner_id(engine)
    seed_market(engine)
    watch(engine, alice, ["NVDA"])
    fire_alert(engine, alice, "f1", "alert one", NOW - timedelta(hours=3))
    prefs = DigestPrefs(close=True, channels=["ntfy"])
    j = job(engine)
    first = j.send_one(alice, prefs, "close", CLOSE_DAY)
    assert first is not None and "alert one" in first.body and first.alert_cursor > 0
    fire_alert(engine, alice, "f2", "alert two", NOW - timedelta(hours=1))
    # Replacing the same day's digest starts from the digest before it (none): both alerts.
    again = j.send_one(alice, prefs, "close", CLOSE_DAY, replace=True)
    assert again is not None
    assert "alert one" in again.body and "alert two" in again.body
    assert len(digests(engine)) == 1


def test_cursor_only_advances_for_digests_that_went_out(engine: Engine) -> None:
    alice = owner_id(engine)
    seed_market(engine)
    watch(engine, alice, ["NVDA"])
    fire_alert(engine, alice, "f1", "alert one", NOW - timedelta(hours=3))
    j = job(engine)
    ok = j.send_one(
        alice, DigestPrefs(channels=["ntfy"]), "close", date(2026, 12, 14), replace=True
    )
    assert ok is not None and ok.alert_cursor > 0
    cursor = ok.alert_cursor
    fire_alert(engine, alice, "f2", "alert two", NOW - timedelta(hours=1))
    # No channel: the alert list was not delivered, so the cursor stays.
    nochannel = j.send_one(
        alice, DigestPrefs(channels=["telegram"]), "close", CLOSE_DAY, replace=True
    )
    assert nochannel is not None and nochannel.status == "nochannel"
    assert nochannel.alert_cursor == cursor
    assert "alert two" in nochannel.body
    # Alerts section off: nothing of the alert log is covered.
    off = DigestPrefs(channels=["ntfy"], sections=Sections(alerts=False))
    quiet = j.send_one(alice, off, "preopen", PREOPEN_DAY, replace=True)
    assert quiet is not None and quiet.status == "queued" and quiet.alert_cursor == cursor
    # Empty scheduled digest: also unchanged.
    empty = j.send_one(
        alice,
        DigestPrefs(
            preopen=True,
            channels=["ntfy"],
            sections=Sections(
                market=False, movers=False, highs=False, earnings=False, alerts=False
            ),
        ),
        "preopen",
        date(2026, 12, 21),
    )
    assert empty is not None and empty.status == "empty" and empty.alert_cursor == cursor


def test_holdings_stay_out_of_other_sections_unless_enabled(engine: Engine) -> None:
    alice = owner_id(engine)
    seed_market(engine)
    snap(engine, "SECRET", new_hi52=True, chg1d_pct=1.0)
    with Session(engine) as s:
        s.add(
            m.ScreenerSymbol(
                symbol="SECRET",
                cls="stocks",
                name="S",
                grp="x",
                rank=2,
                source="bundled",
                updated_at=NOW,
            )
        )
        s.add(
            m.ScreenerFundamental(
                symbol="SECRET",
                provider="demo",
                next_earnings_ts=int(datetime(2026, 12, 17, 21, tzinfo=UTC).timestamp()),
            )
        )
        s.commit()
    watch(engine, alice, ["NVDA"])
    hold(engine, alice, "SECRET", 5)
    j = job(engine)
    off = j.send_one(alice, DigestPrefs(close=True), "close", CLOSE_DAY, replace=True)
    assert off is not None and "SECRET" not in off.body
    on = j.send_one(
        alice,
        DigestPrefs(close=True, sections=Sections(holdings=True)),
        "close",
        CLOSE_DAY,
        replace=True,
    )
    assert on is not None and "New highs (2): NVDA, SECRET" in on.body
    assert "SECRET" in on.body.split("Earnings")[1]


def snapshot_run(
    engine: Engine,
    day: date = CLOSE_DAY,
    status: str = "done",
    finished: datetime | None = NOW + timedelta(minutes=1),
) -> None:
    with Session(engine) as s:
        s.add(
            m.ScreenerRun(
                kind="snapshot",
                trigger="schedule",
                provider="demo",
                target_date=day,
                status=status,
                total=1,
                done=1,
                failed=0,
                tokens=0,
                started_at=NOW,
                finished_at=finished,
            )
        )
        s.commit()


LATER = NOW + timedelta(minutes=30)


def test_close_digest_lost_to_a_restart_is_caught_up_once(engine: Engine) -> None:
    alice = owner_id(engine)
    seed_market(engine)
    watch(engine, alice, ["NVDA"])
    put_prefs(engine, alice, close=True, channels=["ntfy"])
    snapshot_run(engine)  # finished, but the server stopped before the digest was stored
    j = job(engine)
    # Right after the run its own pass is still to come.
    assert j.close_tick(NOW + timedelta(minutes=2)) == 0
    assert j.close_tick(LATER) == 1
    [d] = digests(engine)
    assert (d.edition, d.day, d.status, d.partial) == ("close", CLOSE_DAY, "queued", False)
    assert j.close_tick(LATER) == 0
    assert j.run_edition("close", CLOSE_DAY) == 0
    assert len(deliveries(engine)) == 1


def test_the_loop_catches_up_by_itself(engine: Engine) -> None:
    alice = owner_id(engine)
    put_prefs(engine, alice, close=True, channels=["ntfy"])
    snapshot_run(engine)
    j = job(engine, tick_s=0.05)
    j._now = lambda: LATER

    async def go() -> None:
        j.start()
        for _ in range(100):
            await asyncio.sleep(0.05)
            if digests(engine):
                break
        await j.stop()

    asyncio.run(go())
    assert [d.day for d in digests(engine)] == [CLOSE_DAY]


def test_catch_up_sends_nothing_of_the_past(engine: Engine) -> None:
    alice = owner_id(engine)
    put_prefs(engine, alice, close=True, channels=["ntfy"])
    j = job(engine)
    assert j.close_tick(LATER) == 0  # no run ever
    snapshot_run(engine)
    assert j.close_tick(NOW + timedelta(days=5)) == 0  # too old to be news
    with system_maker(engine)() as s:  # switched on after the run
        s.scalars(select(m.Setting).where(m.Setting.key == "digest")).one().updated_at = LATER
        s.commit()
    assert j.close_tick(LATER + timedelta(minutes=1)) == 0
    assert digests(engine) == []


def test_catch_up_waits_while_a_later_session_replaces_the_prices(engine: Engine) -> None:
    put_prefs(engine, owner_id(engine), close=True, channels=["ntfy"])
    snapshot_run(engine)
    snapshot_run(engine, date(2026, 12, 17), "running", None)
    j = job(engine)
    assert j.close_tick(NOW + timedelta(days=1)) == 0


def test_catch_up_gives_up_on_a_digest_that_keeps_failing(
    engine: Engine, monkeypatch: pytest.MonkeyPatch
) -> None:
    put_prefs(engine, owner_id(engine), close=True, channels=["ntfy"])
    snapshot_run(engine)
    j = job(engine)
    calls: list[str] = []

    def broken(who: str, *a: Any, **k: Any) -> None:
        calls.append(who)
        raise RuntimeError("boom")

    monkeypatch.setattr(j, "send_one", broken)
    for _ in range(6):
        assert j.close_tick(LATER) == 0
    assert len(calls) == 3


def test_next_preopen_skips_days_without_trading() -> None:
    at = lambda now: next_preopen(now, "08:30", NY, ())  # noqa: E731
    assert at(utc(2026, 12, 17, 13, 0)) == utc(2026, 12, 17, 13, 30)
    assert at(utc(2026, 12, 17, 13, 30)) == utc(2026, 12, 18, 13, 30)
    assert at(utc(2026, 12, 18, 20)) == utc(2026, 12, 21, 13, 30)  # Friday to Monday
    assert at(utc(2026, 12, 24, 20)) == utc(2026, 12, 28, 13, 30)  # over Christmas


def test_schedule_route(multi_ntfy: Multi) -> None:
    alice, state = multi_ntfy.alice, multi_ntfy.root.app.state
    state.digest._now = lambda: utc(2026, 12, 17, 13, 0)
    got = alice.get("/api/digest/schedule").json()
    assert got["timeZone"] == "America/New_York"
    assert got["preopenAt"] == "2026-12-17T13:30:00Z"
    assert got["closeRunning"] is False
    snapshot_run(state.engine, date(2026, 12, 16), "running", None)
    assert alice.get("/api/digest/schedule").json()["closeRunning"] is True
    state.market_stack.screener._settings = state.market_stack.screener._settings.model_copy(
        update={"screener_enabled": False}
    )
    assert alice.get("/api/digest/schedule").json()["closeAfter"] is None


def test_partial_digest_is_replaced_by_a_complete_run_until_sent(engine: Engine) -> None:
    alice = owner_id(engine)
    seed_market(engine)
    watch(engine, alice, ["NVDA"])
    put_prefs(engine, alice, close=True, channels=["ntfy"])
    j = job(engine)
    assert j.run_edition("close", CLOSE_DAY, partial=True) == 1
    [first] = digests(engine)
    assert first.partial is True
    # The complete rerun of the same day replaces it (nothing was sent yet).
    assert j.run_edition("close", CLOSE_DAY) == 1
    [second] = digests(engine)
    assert second.partial is False and len(deliveries(engine)) == 1
    # A complete digest is never replaced by a scheduled rerun.
    assert j.run_edition("close", CLOSE_DAY) == 0


def test_partial_digest_that_went_out_is_kept(engine: Engine) -> None:
    alice = owner_id(engine)
    seed_market(engine)
    watch(engine, alice, ["NVDA"])
    put_prefs(engine, alice, close=True, channels=["ntfy"])
    j = job(engine)
    assert j.run_edition("close", CLOSE_DAY, partial=True) == 1
    with system_maker(engine)() as s:
        for d in s.scalars(select(m.AlertDelivery)):
            d.status = "sent"
        s.commit()
    assert j.run_edition("close", CLOSE_DAY) == 0
    assert [d.partial for d in digests(engine)] == [True]


class CountingLease:
    def __init__(self, hold_for: int | None = None) -> None:
        self.acquired = 0
        self.released = 0
        self.hold_for = hold_for

    def acquire(self, now: datetime | None = None) -> bool:
        self.acquired += 1
        return self.hold_for is None or self.acquired <= self.hold_for

    def release(self) -> None:
        self.released += 1


def test_lease_is_renewed_before_each_user_and_a_lost_lease_stops_the_pass(
    engine: Engine,
) -> None:
    users = [owner_id(engine), make_user(engine, "bob"), make_user(engine, "carol")]
    for who in users:
        put_prefs(engine, who, close=True, channels=["ntfy"])
    lease = CountingLease()
    j = job(engine, lease=lease)
    assert j.run_edition("close", CLOSE_DAY) == 3
    assert lease.acquired == 1 + 3 and lease.released == 1

    lost = CountingLease(hold_for=2)  # the start, then the first user; lost for the second
    j2 = job(engine, lease=lost)
    assert j2.run_edition("close", date(2026, 12, 15)) == 1
    assert lost.released == 1


def test_preopen_time_must_be_before_noon() -> None:
    with pytest.raises(ValueError, match="before 12:00"):
        DigestPrefs(preopen_time="12:00")
    assert DigestPrefs(preopen_time="11:59").preopen_time == "11:59"


def test_invalid_stored_field_falls_back_alone(
    engine: Engine, caplog: pytest.LogCaptureFixture
) -> None:
    alice = owner_id(engine)
    stored = {
        "close": True,
        "preopen": True,
        "preopenTime": "15:00",
        "channels": ["ntfy"],
        "sections": {"holdings": True, "market": False},
        "surprise": 1,
    }
    with Session(engine) as s:
        scope_to_owner(s, alice)
        s.add(m.Setting(key="digest", value=stored, updated_at=NOW))
        s.commit()
    with caplog.at_level("WARNING"), Session(engine) as s:
        scope_to_owner(s, alice)
        from tickerglass_api.services.digest.prefs import load_prefs

        prefs = load_prefs(s)
    assert prefs.preopen_time == "08:30" and prefs.close and prefs.preopen
    assert prefs.channels == ["ntfy"]
    assert prefs.sections.holdings and not prefs.sections.market
    assert "preopenTime" in caplog.text
    # The job keeps the user: their pre-open digest goes out at the default time.
    assert job(engine).preopen_tick(utc(2026, 12, 17, 13, 30)) == 1


def test_outbox_oldest_pending_includes_digest_deliveries(engine: Engine) -> None:
    from tickerglass_api.metrics.collector import _load_outbox

    alice = owner_id(engine)
    row = job(engine).send_one(
        alice, DigestPrefs(channels=["ntfy"]), "close", CLOSE_DAY, replace=True
    )
    assert row is not None
    with system_maker(engine)() as s:
        counts, oldest = _load_outbox(s)
    assert counts.get("pending") == 1
    assert oldest is not None and abs((oldest - NOW).total_seconds()) < 1


def test_migration_roundtrip_with_digest_rows(tmp_path: Path) -> None:
    import sqlite3

    from alembic import command
    from alembic.config import Config

    import tickerglass_api.db as dbmod

    url = f"sqlite:///{tmp_path}/m.db"
    run_migrations(url)
    eng = make_engine(url)
    alice = owner_id(eng)
    row = job(eng).send_one(alice, DigestPrefs(channels=["ntfy"]), "close", CLOSE_DAY, replace=True)
    assert row is not None
    with Session(eng) as s:
        scope_to_owner(s, alice)
        log = m.AlertLog(
            owner_id=alice,
            fire_id="x",
            alert_name="a",
            symbol="S",
            interval="1D",
            kind="fired",
            fired_at=NOW,
            bar_time=0,
            message="m",
            values={},
            delayed=False,
            final=False,
            read=False,
        )
        s.add(log)
        s.flush()
        s.add(
            m.AlertDelivery(
                log_id=log.id, channel="ntfy", status="pending", attempts=0, next_attempt_at=NOW
            )
        )
        s.commit()
    eng.dispose()
    cfg = Config()
    cfg.set_main_option("script_location", str(Path(dbmod.__file__).parent / "migrations"))
    cfg.set_main_option("sqlalchemy.url", url)
    command.downgrade(cfg, "e7a31c5b9d42")
    con = sqlite3.connect(tmp_path / "m.db")
    cols = {r[1]: r[3] for r in con.execute("pragma table_info(alert_deliveries)")}
    assert "digest_id" not in cols and cols["log_id"] == 1  # log_id required again
    assert con.execute("select count(*) from alert_deliveries").fetchone()[0] == 1  # the alert's
    assert not con.execute("select name from sqlite_master where name = 'digests'").fetchall()
    con.close()
    command.upgrade(cfg, "head")
    con = sqlite3.connect(tmp_path / "m.db")
    assert con.execute("select count(*) from digests").fetchone()[0] == 0
    assert con.execute("select count(*) from alert_deliveries").fetchone()[0] == 1
    con.close()


def test_preview_skips_ai_and_is_rate_limited(multi_ntfy: Multi) -> None:
    alice = multi_ntfy.alice
    alice.put("/api/digest/prefs", json={"ai": True})
    first = alice.post("/api/digest/preview?edition=close").json()
    assert first["aiSkipped"] is True
    alice.put("/api/digest/prefs", json={"ai": False})
    assert alice.post("/api/digest/preview?edition=close").json()["aiSkipped"] is False
    codes = [alice.post("/api/digest/preview?edition=close").status_code for _ in range(6)]
    assert codes[-1] == 429 and codes[:3] == [200, 200, 200]
    assert multi_ntfy.bob.post("/api/digest/preview?edition=close").status_code == 200  # per user


def test_prefs_route_refuses_a_late_preopen_time(multi_ntfy: Multi) -> None:
    res = multi_ntfy.alice.put("/api/digest/prefs", json={"preopenTime": "13:00"})
    assert res.status_code == 422


def test_close_day_waits_for_the_nightly_run(engine: Engine) -> None:
    j = job(engine)
    after_close = datetime(2026, 12, 16, 21, 19, tzinfo=UTC)  # 16:19 New York
    assert j.default_day("close", after_close) == CLOSE_DAY  # no run ever: nothing to wait for

    def ran(day: date, status: str) -> None:
        with Session(engine) as s:
            s.add(
                m.ScreenerRun(
                    kind="snapshot",
                    trigger="schedule",
                    provider="demo",
                    target_date=day,
                    status=status,
                    total=1,
                    done=1,
                    failed=0,
                    tokens=0,
                    started_at=NOW,
                )
            )
            s.commit()

    ran(date(2026, 12, 15), "done")
    ran(CLOSE_DAY, "running")
    assert j.default_day("close", after_close) == date(2026, 12, 15)
    # Sending by hand then leaves today's scheduled digest alone.
    alice = owner_id(engine)
    prefs = put_prefs(engine, alice, close=True, channels=["ntfy"])
    j.send_one(alice, prefs, "close", j.default_day("close", after_close), replace=True)
    seed_market(engine)
    assert j.run_edition("close", CLOSE_DAY) == 1
    ran(CLOSE_DAY, "done")
    assert j.default_day("close", after_close) == CLOSE_DAY


class SlowBackend(DemoBackend):
    """Thinks until released (or aborted), then writes one sentence."""

    def __init__(self) -> None:
        self.release = threading.Event()
        self.aborted = False

    def open_chat(self, *a: Any, **k: Any) -> Any:
        outer = self

        class Stream:
            def __iter__(self) -> Iterator[dict[str, Any]]:
                yield {"t": "thinking", "text": "hmm"}
                yield {"t": "delta", "text": "Half a"}
                outer.release.wait(20)
                if not outer.aborted:
                    yield {"t": "delta", "text": " calm day."}

            def abort(self) -> None:
                if not outer.release.is_set():
                    outer.aborted = True
                    outer.release.set()

        return Stream()


def test_summary_that_runs_out_of_time_is_dropped_whole() -> None:
    text = summarize(
        runtime_for(SlowBackend()),
        settings(),
        "u",
        "t",
        cloud_allowed=lambda *_: True,
        timeout_s=0.05,
    )
    assert text is None  # not "Half a"


def test_send_now_with_ai_goes_on_in_the_background(multi_ntfy: Multi) -> None:
    alice, bob = multi_ntfy.alice, multi_ntfy.bob
    job = multi_ntfy.root.app.state.digest
    # Something to report: without a section there is nothing to summarise.
    snap(multi_ntfy.root.app.state.engine, "SPY", chg1d_pct=0.45)
    job._now = lambda: NOW
    backend = SlowBackend()
    job._ai_runtime = lambda: runtime_for(backend)
    prefs = {"close": True, "channels": ["ntfy"], "ai": True}
    assert alice.put("/api/digest/prefs", json=prefs).status_code == 200
    assert alice.get("/api/digest/send-now").json() is None
    sent = alice.post("/api/digest/send-now?edition=close")
    assert sent.status_code == 202 and sent.json()["status"] == "writing"
    assert alice.get("/api/digest/send-now").json()["status"] == "writing"
    assert bob.get("/api/digest/send-now").json() is None
    assert alice.post("/api/digest/send-now?edition=close").status_code == 409
    assert alice.get("/api/digest/history").json() == []
    backend.release.set()
    end = time.monotonic() + 10
    while (state := alice.get("/api/digest/send-now").json())["status"] == "writing":
        assert time.monotonic() < end
        time.sleep(0.02)
    assert state["status"] == "sent" and state["summary"] is True
    [row] = alice.get("/api/digest/history").json()
    assert row["content"]["summary"] == "Half a calm day."


def test_no_digest_while_prices_are_being_replaced(multi_ntfy: Multi) -> None:
    alice, state = multi_ntfy.alice, multi_ntfy.root.app.state
    state.digest._now = lambda: datetime(2026, 12, 16, 22, 40, tzinfo=UTC)
    alice.put("/api/digest/prefs", json={"close": True, "channels": ["ntfy"]})

    def run(day: date, status: str) -> int:
        with Session(state.engine) as s:
            row = m.ScreenerRun(
                kind="snapshot",
                trigger="schedule",
                provider="demo",
                target_date=day,
                status=status,
                total=300,
                done=100,
                failed=0,
                tokens=0,
                started_at=NOW,
            )
            s.add(row)
            s.commit()
            return row.id

    run(date(2026, 12, 15), "done")
    current = run(CLOSE_DAY, "running")
    for path in ("preview", "send-now"):
        res = alice.post(f"/api/digest/{path}?edition=close")
        assert res.status_code == 409
        assert "100 of 300 symbols, about 20 min left" in res.json()["detail"]
    assert alice.get("/api/digest/history").json() == []
    with Session(state.engine) as s:
        row = s.get(m.ScreenerRun, current)
        assert row is not None
        row.status = "done"
        s.commit()
    assert alice.post("/api/digest/preview?edition=close").json()["day"] == CLOSE_DAY.isoformat()
    # A repeat of a finished run does not get in the way, and the refusals cost no attempt.
    run(CLOSE_DAY, "running")
    assert alice.post("/api/digest/send-now?edition=close").status_code == 200


def test_crypto_of_the_last_utc_day_is_shown_with_its_date(engine: Engine) -> None:
    alice = owner_id(engine)
    seed_market(engine)
    snap(engine, "BTC-USD", day=date(2026, 12, 15), chg1d_pct=-3.0, new_lo52=True)
    snap(engine, "ETH-USD", day=date(2026, 12, 14), chg1d_pct=-9.0)  # stale
    snap(engine, "MSFT", day=date(2026, 12, 15), chg1d_pct=8.0)  # a stock must be of the session
    watch(engine, alice, ["NVDA", "BTC-USD", "ETH-USD", "MSFT"])
    j = job(engine)
    row = j.send_one(alice, DigestPrefs(close=True), "close", CLOSE_DAY)
    assert row is not None
    assert "Crypto (Tue 15 Dec, UTC)\nBTC-USD -3.00%" in row.body
    assert "Crypto is for Tue 15 Dec (UTC)" in row.body  # under the new lows
    assert "ETH-USD" not in row.body and "MSFT" not in row.body
    # Once the crypto day of the session itself is there, it needs no date.
    snap(engine, "ETH-USD", chg1d_pct=1.0)
    again = j.send_one(alice, DigestPrefs(close=True), "close", CLOSE_DAY, replace=True)
    assert again is not None and "\nCrypto\nETH-USD +1.00%" in again.body
    assert "BTC-USD" not in again.body


def test_alerts_fired_after_the_log_was_cleared_are_not_missed(engine: Engine) -> None:
    alice = owner_id(engine)
    prefs = DigestPrefs(close=True, channels=["ntfy"])
    j = job(engine)
    for i in range(2):
        fire_alert(engine, alice, f"old{i}", f"old {i}", NOW - timedelta(hours=3))
    first = j.send_one(alice, prefs, "close", date(2026, 12, 14), replace=True)
    assert first is not None and first.alert_cursor > 0
    with system_maker(engine)() as s:
        s.execute(delete(m.AlertLog))
        s.commit()
    # More than were cleared, so reused ids would pass the old cursor. One was delivered late.
    fire_alert(engine, alice, "late", "new late", NOW - timedelta(days=3))
    for i in range(2):
        fire_alert(engine, alice, f"new{i}", f"new {i}", NOW)
    second = j.send_one(alice, prefs, "close", CLOSE_DAY, replace=True)
    assert second is not None
    assert all(name in second.body for name in ("new late", "new 0", "new 1"))


def test_migration_stops_id_reuse_and_keeps_deliveries(tmp_path: Path) -> None:
    url = f"sqlite:///{tmp_path}/old.db"
    cfg = Config()
    cfg.set_main_option("script_location", str(Path(db.__file__).parent / "migrations"))
    cfg.set_main_option("sqlalchemy.url", url)
    command.upgrade(cfg, "c4e8a1f7d930")
    eng = make_engine(url)
    alice = owner_id(eng)
    fire_alert(eng, alice, "f1", "one", NOW)
    with system_maker(eng)() as s:
        [log_id] = s.scalars(select(m.AlertLog.id))
        s.add(
            m.AlertDelivery(
                log_id=log_id, channel="ntfy", status="sent", attempts=1, next_attempt_at=NOW
            )
        )
        s.add(
            m.Digest(
                owner_id=alice,
                edition="close",
                day=CLOSE_DAY,
                created_at=NOW,
                subject="s",
                body="b",
                sections={},
                status="queued",
                alert_cursor=log_id + 5,  # the log was cleared after this digest
            )
        )
        s.commit()
    command.upgrade(cfg, "head")
    fire_alert(eng, alice, "f2", "two", NOW)
    assert len(deliveries(eng)) == 1
    with system_maker(eng)() as s:
        assert s.scalar(select(func.max(m.AlertLog.id))) == log_id + 6
    eng.dispose()
