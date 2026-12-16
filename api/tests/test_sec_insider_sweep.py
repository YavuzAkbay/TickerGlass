"""The insider sweep behind the screener fields (docs/sec.md): selection of stale symbols,
pacing, failure isolation, the lease, the idle states, universe removal, the sliding window,
parity with the panel summary, the query join and the routes. SEC is a fake `send`."""

import asyncio
from collections.abc import Iterator
from datetime import timedelta
from pathlib import Path
from typing import Any

import pytest
from multiuser import Multi
from sqlalchemy import Engine, select
from sqlalchemy.orm import Session
from test_sec_insiders import NOW, UA, Sec, Time

from tickerglass_api import models as m
from tickerglass_api.db import make_engine, run_migrations
from tickerglass_api.services.screener.lease import Lease
from tickerglass_api.services.sec.config import save_screener_insiders, save_user_agent
from tickerglass_api.services.sec.insider_sweep import (
    InsiderSweepJob,
    eligible,
    recompute,
)
from tickerglass_api.services.sec.insiders import InsiderService
from tickerglass_api.settings import Settings


@pytest.fixture
def db(tmp_path: Path) -> Iterator[Engine]:
    url = f"sqlite:///{tmp_path}/s.db"
    run_migrations(url)
    engine = make_engine(url)
    yield engine
    engine.dispose()


def add_symbols(engine: Engine, *symbols: tuple[str, str]) -> None:
    with Session(engine) as s, s.begin():
        for i, (symbol, cls) in enumerate(symbols):
            s.add(
                m.ScreenerSymbol(
                    symbol=symbol,
                    cls=cls,
                    name=symbol,
                    grp="g",
                    exchange=None,
                    rank=i,
                    source="bundled",
                    fail_count=0,
                    updated_at=NOW,
                )
            )


def make(
    db: Engine, *, enabled: bool = True, ua: str | None = UA
) -> tuple[InsiderSweepJob, Sec, Time, list[float]]:
    sec, clock, sleeps = Sec(), Time(), []
    svc = InsiderService(
        db,
        Settings(_env_file=None, sec_user_agent=ua),
        send=sec,
        clock=clock,  # type: ignore[call-arg]
    )
    if enabled:
        save_screener_insiders(db, True)
    job = InsiderSweepJob(
        db,
        Settings(_env_file=None, sec_user_agent=ua),
        insiders=lambda: svc,
        now=clock,
        sleep=sleeps.append,
    )
    return job, sec, clock, sleeps


def rows(db: Engine) -> dict[str, m.ScreenerInsider]:
    with Session(db) as s:
        return {r.symbol: r for r in s.scalars(select(m.ScreenerInsider))}


def test_idle_while_off_or_not_configured(db: Engine) -> None:
    add_symbols(db, ("AAPL", "stocks"))
    job, sec, _, _ = make(db, enabled=False)
    assert job.unavailable() == "the insider screener fields are not enabled"
    assert job.tick() is False
    save_screener_insiders(db, True)
    nojob, _, _, _ = make(db, ua=None)
    assert "User-Agent" in (nojob.unavailable() or "") and nojob.tick() is False
    assert sec.calls == [] and rows(db) == {}


def test_sweep_fills_rows_and_status(db: Engine) -> None:
    add_symbols(db, ("AAPL", "stocks"), ("TSLA", "stocks"), ("VOD.L", "stocks"), ("SPY", "etfs"))
    job, sec, _, sleeps = make(db)
    assert job.tick() is True
    got = rows(db)
    # TSLA's submissions 404: skipped (isolated), never stored; the foreign and ETF rows too.
    assert set(got) == {"AAPL"}
    aapl = got["AAPL"]
    assert (aapl.cik, aapl.net_value, aapl.net_shares) == (320193, 95100.0, 3000.0)
    assert (aapl.buyers, aapl.sellers, aapl.buys, aapl.sells) == (2, 1, 2, 2)
    assert aapl.as_of == NOW.date()
    assert sleeps and all(s > 0 for s in sleeps)  # paced after each symbol
    st = job.status()
    assert st["enabled"] is True and st["symbols"] == 2 and st["swept"] == 1
    assert st["pending"] == 1 and st["running"] is False
    assert st["lastRunAt"] == NOW.isoformat() and "1 symbols" in st["error"]


def test_only_stale_symbols_are_swept_again(db: Engine) -> None:
    add_symbols(db, ("AAPL", "stocks"))
    job, sec, clock, _ = make(db)
    job.tick()
    n = len(sec.calls)
    clock.now += timedelta(hours=2)
    job.tick()
    assert len(sec.calls) == n  # fresh: nothing fetched
    clock.now += timedelta(hours=21)
    job.tick()
    assert sec.count("https://data.sec.gov/submissions/") == 2  # checked again, no new filings
    assert sec.count("https://www.sec.gov/Archives/") == 3


def test_window_slides_without_new_filings(db: Engine) -> None:
    add_symbols(db, ("AAPL", "stocks"))
    job, _, clock, _ = make(db)
    job.tick()
    assert rows(db)["AAPL"].buys == 2
    # Past 2026-12-08 + 90 days only the newest buy would be gone; move far enough for all.
    clock.now += timedelta(days=100)
    assert recompute(db, clock.now) == 1
    got = rows(db)["AAPL"]
    assert (got.buys, got.sells, got.net_value, got.net_shares) == (0, 0, 0.0, 0.0)


def test_universe_removal_and_off_switch(db: Engine) -> None:
    add_symbols(db, ("AAPL", "stocks"))
    job, _, clock, _ = make(db)
    job.tick()
    assert set(rows(db)) == {"AAPL"}
    with Session(db) as s, s.begin():
        s.query(m.ScreenerSymbol).delete()
    assert recompute(db, clock.now) == 0 and rows(db) == {}


def test_unfetched_symbols_stay_null(db: Engine) -> None:
    add_symbols(db, ("AAPL", "stocks"))
    job, sec, clock, _ = make(db)
    sec.down = True  # even the ticker map fails: nothing fetched, nothing stored
    job.tick()
    assert rows(db) == {}
    assert "company_tickers" in (job.status()["error"] or "")


def test_a_poison_symbol_does_not_end_the_pass(db: Engine) -> None:
    add_symbols(db, ("AAPL", "stocks"), ("TSLA", "stocks"))
    job, sec, _, _ = make(db)
    real = sec.__call__

    def flaky(url: str, headers: Any, timeout: float) -> Any:
        if "CIK0001318605" in url:
            raise OSError("boom")
        return real(url, headers, timeout)

    job._insiders()._send = flaky  # type: ignore[attr-defined]
    job.tick()
    assert set(rows(db)) == {"AAPL"}


def test_consecutive_upstream_failures_end_the_pass(
    db: Engine, monkeypatch: pytest.MonkeyPatch
) -> None:
    add_symbols(db, ("AAPL", "stocks"), ("TSLA", "stocks"), ("BRK-B", "stocks"))
    monkeypatch.setattr("tickerglass_api.services.sec.insider_sweep.MAX_CONSECUTIVE_FAILURES", 2)
    job, sec, _, _ = make(db)
    job.tick()
    with Session(db) as s, s.begin():
        s.query(m.SecFetchState).delete()
    sec.down = True
    n = len(sec.calls)
    job.tick()
    assert len(sec.calls) - n == 2  # the third symbol is never tried
    assert "unavailable" in (job.status()["error"] or "")


def test_recently_failed_symbols_are_skipped_and_sort_last(db: Engine) -> None:
    add_symbols(db, ("AAPL", "stocks"), ("TSLA", "stocks"))
    job, sec, clock, _ = make(db)
    job.tick()
    n = len(sec.calls)
    with Session(db) as s, s.begin():
        s.query(m.SecFetchState).delete()
        s.add(m.SecFetchState(cik=320193, last_attempt=clock.now - timedelta(minutes=1)))
        s.add(m.SecFetchState(cik=1318605, last_attempt=clock.now - timedelta(hours=1)))
    job.tick()
    urls = sec.calls[n:]
    assert all("CIK0000320193" not in u for u in urls) and urls  # AAPL waits out its back-off


def test_the_pace_is_kept_after_a_skipped_symbol_too(db: Engine) -> None:
    add_symbols(db, ("TSLA", "stocks"))  # its submissions answer 404: a ProviderError
    job, _, _, sleeps = make(db)
    job.tick()
    assert len(sleeps) == 1


def test_no_recompute_without_news_on_the_same_day(db: Engine) -> None:
    add_symbols(db, ("AAPL", "stocks"))
    job, _, clock, _ = make(db)
    job.tick()
    first = rows(db)["AAPL"].computed_at
    clock.now += timedelta(hours=2)  # nothing stale, same day
    job.tick()
    assert rows(db)["AAPL"].computed_at == first
    clock.now += timedelta(days=1)  # the window slides
    job.tick()
    assert rows(db)["AAPL"].computed_at != first


def test_recompute_does_not_resurrect_rows_after_the_switch_is_off(db: Engine) -> None:
    add_symbols(db, ("AAPL", "stocks"))
    job, _, clock, _ = make(db)
    job.tick()
    save_screener_insiders(db, False)
    with Session(db) as s, s.begin():
        s.query(m.ScreenerInsider).delete()
    assert recompute(db, clock.now) == 0 and rows(db) == {}


def test_lease_is_respected(db: Engine) -> None:
    add_symbols(db, ("AAPL", "stocks"))
    job, sec, _, _ = make(db)
    Lease(db, "sec-insider-sweep", owner="other").acquire(NOW)
    assert job.tick() is False and sec.calls == []
    assert not job.running and job.active()
    Lease(db, "sec-insider-sweep", owner="other").release()


def test_run_now_and_stop(db: Engine) -> None:
    add_symbols(db, ("AAPL", "stocks"))
    job, _, _, _ = make(db)

    async def go() -> None:
        job.start()
        assert await job.run_now() is True
        await asyncio.to_thread(job._idle.wait, 5)  # the pass ends on its own
        await job.stop()

    asyncio.run(go())
    assert set(rows(db)) == {"AAPL"} and not job.running


def test_eligible_uses_the_stored_map_only(db: Engine) -> None:
    add_symbols(db, ("AAPL", "stocks"))
    assert eligible(db) == {}  # map not loaded yet


def test_summary_parity_with_the_panel(db: Engine) -> None:
    add_symbols(db, ("AAPL", "stocks"))
    job, sec, clock, _ = make(db)
    job.tick()
    panel = InsiderService(
        db,
        Settings(_env_file=None, sec_user_agent=UA),
        send=sec,
        clock=clock,  # type: ignore[call-arg]
    ).get("AAPL", 365)["summary"]
    row = rows(db)["AAPL"]
    assert (row.net_value, row.net_shares, row.buyers, row.sellers, row.buys, row.sells) == (
        panel["net_value"],
        panel["net_shares"],
        panel["buyers"],
        panel["sellers"],
        panel["buys"],
        panel["sells"],
    )


# ------------------------------------------------------------------ routes + query


def wire(client: Any, sec: Sec | None = None) -> Sec:
    sec = sec or Sec()
    app = client.app
    svc = InsiderService(
        app.state.engine,
        Settings(_env_file=None, sec_user_agent=UA),
        send=sec,
        clock=Time(),  # type: ignore[call-arg]
    )
    app.state.insiders = svc
    return sec


def test_config_status_toggle_and_sweep_route(multi: Multi) -> None:
    owner = multi.owner
    wire(owner)
    block = owner.get("/api/sec/config").json()["screenerInsiders"]
    assert block == {
        "enabled": False,
        "symbols": 0,
        "swept": 0,
        "pending": 0,
        "lastRunAt": None,
        "running": False,
        "error": None,
    }
    assert multi.alice.post("/api/sec/insiders/sweep").status_code == 403
    res = owner.post("/api/sec/insiders/sweep")
    assert res.status_code == 409 and "User-Agent" in res.json()["detail"]
    save_user_agent(owner.app.state.engine, UA)  # type: ignore[attr-defined]
    res = owner.post("/api/sec/insiders/sweep")
    assert res.status_code == 409 and "not enabled" in res.json()["detail"]
    res = owner.put("/api/sec/config", json={"screenerInsiders": True}).json()
    assert res["screenerInsiders"]["enabled"] is True
    assert owner.put("/api/sec/config", json={}).json()["screenerInsiders"]["enabled"] is True
    assert multi.alice.put("/api/sec/config", json={"screenerInsiders": False}).status_code == 403


def test_off_switch_forgets_rows_and_hides_the_fields(multi: Multi) -> None:
    owner = multi.owner
    eng = owner.app.state.engine  # type: ignore[attr-defined]
    ids = ["insiderNetValue90d", "insiderNetShares90d", "insiderBuyers90d", "insiderSellers90d"]

    def defs() -> dict[str, Any]:
        out = owner.get("/api/screener/fields").json()["fields"]
        return {f["id"]: f for f in out if f["id"] in ids}

    got = defs()
    assert set(got) == set(ids) and all(not f["available"] for f in got.values())
    assert {f["category"] for f in got.values()} == {"insider"}
    assert (got["insiderNetValue90d"]["type"], got["insiderNetValue90d"]["unit"]) == (
        "money",
        "USD",
    )
    owner.put("/api/sec/config", json={"screenerInsiders": True})
    assert all(f["available"] for f in defs().values())
    woken: list[str] = []
    owner.app.state.insider_sweep.wake = lambda: woken.append("sweep")  # type: ignore[attr-defined]
    owner.put("/api/sec/config", json={"userAgent": UA})
    assert woken == ["sweep"]  # a new User-Agent wakes the waiting sweep
    with Session(eng) as s, s.begin():
        s.add(
            m.ScreenerInsider(
                symbol="AAPL",
                cik=1,
                net_value=1.0,
                net_shares=1.0,
                buyers=1,
                sellers=0,
                buys=1,
                sells=0,
                as_of=NOW.date(),
                computed_at=NOW,
            )
        )
    owner.put("/api/sec/config", json={"screenerInsiders": False})
    assert rows(eng) == {}
