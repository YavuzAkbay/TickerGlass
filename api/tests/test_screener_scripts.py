"""Script columns (docs/screener.md): the user routes, the alerts service routes, run keys,
claims and retries, the value swap, and scans over script fields."""

from collections.abc import Callable
from datetime import UTC, date, datetime, timedelta
from typing import Any

import pytest
from fastapi.testclient import TestClient
from multiuser import Multi, system_session
from sqlalchemy import delete, func, select, update
from sqlalchemy.orm import Session
from test_screener_query import NOW, TARGET, add_run, add_snap, add_symbol
from test_userdata import engine_of

from tickerglass_api import models as m
from tickerglass_api.ownership import scope_to_owner
from tickerglass_api.services.cache_source import ensure_cache_source
from tickerglass_api.services.screener import query
from tickerglass_api.services.screener import scripts as sx
from tickerglass_api.services.screener.schemas import ScanRequest

SVC = {"X-Alerts-Token": "svc-token-0123456789abcdef0123456789abcdef"}
BASE = "/api/screener/scripts"
MANIFEST = {
    "id": "user:s1",
    "inputs": {
        "length": {"kind": "int", "default": 20, "min": 1, "max": 200},
        "source": {"kind": "source", "default": "close"},
        "mode": {"kind": "enum", "default": "a", "options": ["a", "b"]},
    },
    "outputs": [
        {"type": "plot", "id": "line", "title": "Line"},
        {"type": "hline", "id": "zero", "title": "Zero"},
    ],
}
SYMBOLS = ["AAA", "BBB", "CCC"]
#: A daily bar every seeded symbol has, older than any a test adds.
OLD_TS = 0


@pytest.fixture
def scripts_multi(make_client: Callable[..., TestClient]) -> Multi:
    from multiuser import _build

    multi = _build(
        make_client,
        alerts_internal_token=SVC["X-Alerts-Token"],
        screener_stale_days="36500",  # the seeded snapshots are of a fixed past date
    )
    with system_session(engine_of(multi.root)) as s:
        for rank, sym in enumerate(SYMBOLS, start=1):
            add_symbol(s, sym, rank)
            add_snap(s, sym, last=100.0 + rank, prev_last=100.0, sma20=1.0, prev_sma20=1.0)
            add_bar(s, sym, OLD_TS, 1.0)
        s.commit()
    rerun(multi)
    return multi


def rerun(multi: Multi, **kw: Any) -> None:
    """A finished snapshot run of the app's active provider."""
    provider = sx.active_provider(multi.root.app)
    with system_session(engine_of(multi.root)) as s:
        add_run(s, **kw)
        s.flush()
        newest = s.scalar(select(func.max(m.ScreenerRun.id)))
        s.execute(update(m.ScreenerRun).where(m.ScreenerRun.id == newest).values(provider=provider))
        s.commit()


def add_script(client: TestClient, sid: str = "s1", **manifest: Any) -> dict[str, Any]:
    res = client.post(
        "/api/user-scripts",
        json={
            "id": sid,
            "name": f"Script {sid}",
            "source": "src",
            "manifest": {**MANIFEST, "id": f"user:{sid}", **manifest},
            "apiVersion": 1,
        },
    )
    assert res.status_code == 201, res.text
    out: dict[str, Any] = res.json()
    return out


def body(**kw: Any) -> dict[str, Any]:
    return {"scriptId": "s1", "output": "line", "inputs": {}, "name": "Mine", **kw}


def add_column(client: TestClient, **kw: Any) -> dict[str, Any]:
    res = client.post(BASE, json=body(**kw))
    assert res.status_code == 201, res.text
    out: dict[str, Any] = res.json()
    return out


def listed(client: TestClient) -> list[dict[str, Any]]:
    out: list[dict[str, Any]] = client.get(BASE).json()["columns"]
    return out


def work(multi: Multi) -> dict[str, Any] | None:
    res = multi.new_client().get(f"{BASE}/work", headers=SVC)
    assert res.status_code == 200, res.text
    out: dict[str, Any] | None = res.json()
    return out


def post(multi: Multi, job: dict[str, Any], **kw: Any) -> Any:
    payload = {
        "columnId": job["columnId"],
        "ownerId": job["ownerId"],
        "key": job["key"],
        "values": [],
        "failed": 0,
        "done": False,
        "error": None,
        **kw,
    }
    return multi.new_client().post(f"{BASE}/results", json=payload, headers=SVC)


def val(symbol: str, value: float | None, prev: float | None = None) -> dict[str, Any]:
    return {"symbol": symbol, "value": value, "prev": prev}


def finish(multi: Multi, values: list[dict[str, Any]]) -> dict[str, Any]:
    job = work(multi)
    assert job is not None
    res = post(multi, job, values=values, done=True)
    assert res.status_code == 200, res.text
    return job


def age(multi: Multi, delta: timedelta) -> None:
    with system_session(engine_of(multi.root)) as s:
        row = s.scalars(select(m.ScreenerScriptColumn)).one()
        assert row.claimed_at is not None
        row.claimed_at = row.claimed_at - delta
        s.commit()


def scan(client: TestClient, **kw: Any) -> Any:
    return client.post(
        "/api/screener/scan", json={"universe": {"kind": "symbols", "symbols": SYMBOLS}, **kw}
    )


def rule(field: str, op: str, value: Any) -> dict[str, Any]:
    return {"op": "and", "rules": [{"field": field, "op": op, "value": value}]}


def symbols(res: Any) -> list[str]:
    assert res.status_code == 200, res.text
    return [r["symbol"] for r in res.json()["rows"]]


def value_rows(multi: Multi) -> int:
    with system_session(engine_of(multi.root)) as s:
        return s.scalar(select(func.count()).select_from(m.ScreenerScriptValue)) or 0


# ----------------------------------------------------------------- user routes


def test_create_list_update_delete(scripts_multi: Multi) -> None:
    alice = scripts_multi.alice
    add_script(alice)
    col = add_column(alice, inputs={"length": 5}, name="  Padded  ")
    assert col["fieldId"] == f"script:{col['id']}"
    assert col["name"] == "Padded" and col["inputs"] == {"length": 5}
    assert col["scriptName"] == "Script s1" and col["outputTitle"] == "Line"
    assert col["status"] == "waiting" and col["computedAt"] is None and col["error"] is None
    assert col["covered"] == 0 and col["failed"] == 0
    got = alice.get(BASE).json()
    assert got["max"] == 5 and got["serviceOnline"] is False
    assert [c["id"] for c in got["columns"]] == [col["id"]]
    res = alice.put(f"{BASE}/{col['id']}", json=body(name="Other"))
    assert res.status_code == 200 and res.json()["name"] == "Other"
    assert alice.delete(f"{BASE}/{col['id']}").status_code == 204
    assert listed(alice) == []
    assert alice.delete(f"{BASE}/{col['id']}").status_code == 404


def test_service_online_follows_the_heartbeat(scripts_multi: Multi) -> None:
    beat = {
        "version": "1",
        "startedAt": NOW.isoformat(),
        "series": 0,
        "liveSymbols": 0,
        "polledSeries": 0,
        "lastError": None,
    }
    res = scripts_multi.new_client().post("/api/alerts/service/heartbeat", json=beat, headers=SVC)
    assert res.status_code == 204, res.text
    assert scripts_multi.alice.get(BASE).json()["serviceOnline"] is True


@pytest.mark.parametrize(
    ("manifest", "kw", "status", "code"),
    [
        ({}, {"scriptId": "nope"}, 404, "unknown_script"),
        ({"repaints": True}, {}, 422, "repaints"),
        ({}, {"output": "zero"}, 422, "bad_output"),
        ({}, {"output": "nope"}, 422, "bad_output"),
        ({}, {"inputs": {"length": 0}}, 422, "bad_inputs"),
        ({}, {"inputs": {"length": 201}}, 422, "bad_inputs"),
        ({}, {"inputs": {"length": 1.5}}, 422, "bad_inputs"),
        ({}, {"inputs": {"length": True}}, 422, "bad_inputs"),
        ({}, {"inputs": {"source": "median"}}, 422, "bad_inputs"),
        ({}, {"inputs": {"mode": "c"}}, 422, "bad_inputs"),
        ({}, {"inputs": {"extra": 1}}, 422, "bad_inputs"),
    ],
)
def test_refusals(
    scripts_multi: Multi, manifest: dict[str, Any], kw: dict[str, Any], status: int, code: str
) -> None:
    add_script(scripts_multi.alice, **manifest)
    res = scripts_multi.alice.post(BASE, json=body(**kw))
    assert res.status_code == status, res.text
    assert res.json()["detail"]["code"] == code


def test_no_manifest_name_and_count_limits(scripts_multi: Multi) -> None:
    alice = scripts_multi.alice
    res = alice.post(
        "/api/user-scripts", json={"id": "raw", "name": "r", "source": "x", "apiVersion": 1}
    )
    assert res.status_code == 201
    got = alice.post(BASE, json=body(scriptId="raw"))
    assert got.status_code == 422 and got.json()["detail"]["code"] == "no_manifest"
    add_script(alice)
    for name in ("", "   ", "x" * 61):
        assert alice.post(BASE, json=body(name=name)).status_code == 422
    for _ in range(sx.MAX_COLUMNS):
        add_column(alice)
    over = alice.post(BASE, json=body())
    assert over.status_code == 422 and over.json()["detail"]["code"] == "too_many"


def test_two_users_are_isolated_on_every_route(scripts_multi: Multi) -> None:
    alice, bob = scripts_multi.alice, scripts_multi.bob
    add_script(alice)
    col = add_column(alice)
    finish(scripts_multi, [val("AAA", 5.0)])
    fid = col["fieldId"]
    assert listed(bob) == []
    # Alice's script is unknown to Bob.
    assert bob.post(BASE, json=body()).json()["detail"]["code"] == "unknown_script"
    assert bob.put(f"{BASE}/{col['id']}", json=body()).status_code == 404
    assert bob.delete(f"{BASE}/{col['id']}").status_code == 404
    assert all(f["category"] != "script" for f in bob.get("/api/screener/fields").json()["fields"])
    res = scan(bob, filter=rule(fid, ">", 0))
    assert res.status_code == 422 and res.json()["detail"]["code"] == "unknown_field"
    assert scan(bob, sort={"field": fid}).status_code == 422
    assert scan(bob, fields=[fid]).status_code == 422
    assert symbols(scan(alice, filter=rule(fid, ">", 0))) == ["AAA"]
    # Bob's column can only name Bob's script, and the work item carries its owner's source.
    add_script(bob, "s2")
    add_column(bob, scriptId="s2")
    job = work(scripts_multi)
    assert job is not None
    assert job["ownerId"] == scripts_multi.ids["bob"] and job["scriptId"] == "s2"
    assert post(scripts_multi, job, ownerId=scripts_multi.ids["alice"]).status_code == 409


def test_service_routes_need_the_token(scripts_multi: Multi) -> None:
    for client, headers in (
        (scripts_multi.alice, {}),
        (scripts_multi.owner, {}),
        (scripts_multi.new_client(), {"X-Alerts-Token": "wrong"}),
    ):
        assert client.get(f"{BASE}/work", headers=headers).status_code in (401, 403)
        res = client.get(
            f"{BASE}/bars", params={"symbols": "AAA", "asOf": "2026-01-01"}, headers=headers
        )
        assert res.status_code in (401, 403)
        assert client.post(f"{BASE}/results", json={}, headers=headers).status_code in (401, 403)
    service = scripts_multi.new_client()
    assert service.get(BASE, headers=SVC).status_code == 403
    assert service.post(BASE, json=body(), headers=SVC).status_code == 401


# ---------------------------------------------------------- work, claims, keys


def test_work_item_and_claim(scripts_multi: Multi) -> None:
    assert work(scripts_multi) is None
    add_script(scripts_multi.alice)
    col = add_column(scripts_multi.alice, inputs={"length": 5})
    job = work(scripts_multi)
    assert job is not None
    assert job["columnId"] == col["id"] and job["output"] == "line" and job["revision"] == 1
    assert job["inputs"] == {"length": 5, "source": "close", "mode": "a"}
    assert job["symbols"] == SYMBOLS and job["asOf"] == TARGET.isoformat()
    assert job["source"] == "src" and job["manifest"]["id"] == "user:s1"
    assert listed(scripts_multi.alice)[0]["status"] == "running"
    assert work(scripts_multi) is None  # claimed
    age(scripts_multi, sx.CLAIM_TTL)
    again = work(scripts_multi)
    assert again is not None and again["key"] == job["key"]
    # A report refreshes the claim.
    age(scripts_multi, sx.CLAIM_TTL - timedelta(seconds=30))
    assert post(scripts_multi, again, values=[val("AAA", 1.0)]).status_code == 200
    age(scripts_multi, timedelta(seconds=60))
    assert work(scripts_multi) is None


def test_no_work_without_a_finished_run(make_client: Callable[..., TestClient]) -> None:
    client = make_client()
    add_script(client)
    add_column(client)
    assert client.get(f"{BASE}/work").json() is None
    assert listed(client)[0]["status"] == "waiting"


def test_swap_staleness_and_new_keys(scripts_multi: Multi) -> None:
    alice = scripts_multi.alice
    add_script(alice)
    col = add_column(alice)
    first = work(scripts_multi)
    assert first is not None
    assert post(scripts_multi, first, values=[val("AAA", 1.0)]).status_code == 200
    # Staged values are invisible until the run is done.
    assert symbols(scan(alice, filter=rule(col["fieldId"], ">", 0))) == []
    res = post(
        scripts_multi, first, values=[val("BBB", 2.0), val("CCC", None)], done=True, failed=1
    )
    assert res.json() == {"ok": True}
    now = listed(alice)[0]
    assert now["status"] == "ready" and now["covered"] == 2 and now["failed"] == 1
    assert isinstance(now["computedAt"], int)
    assert work(scripts_multi) is None and post(scripts_multi, first).status_code == 409

    # Renaming keeps the key; changing an input makes a new one, old values stay.
    assert alice.put(f"{BASE}/{col['id']}", json=body(name="New")).json()["status"] == "ready"
    edited = alice.put(f"{BASE}/{col['id']}", json=body(inputs={"length": 3})).json()
    assert edited["status"] == "stale" and edited["covered"] == 2
    second = work(scripts_multi)
    assert second is not None and second["key"] != first["key"]
    assert listed(alice)[0]["status"] == "stale"
    assert post(scripts_multi, second, values=[val("CCC", 9.0)]).status_code == 200
    assert sorted(symbols(scan(alice, filter=rule(col["fieldId"], ">", 0)))) == ["AAA", "BBB"]

    # A script saved mid-run: the old run is refused.
    res = alice.put(
        "/api/user-scripts/s1",
        json={"name": "Script s1", "source": "v2", "manifest": MANIFEST, "apiVersion": 1},
    )
    assert res.status_code == 200, res.text
    assert post(scripts_multi, second, done=True).status_code == 409
    third = work(scripts_multi)
    assert third is not None and third["revision"] == 2
    assert post(scripts_multi, third, values=[val("CCC", 9.0)], done=True).status_code == 200
    assert symbols(scan(alice, filter=rule(col["fieldId"], ">", 0))) == ["CCC"]
    assert value_rows(scripts_multi) == 1

    # A new snapshot date makes it due again.
    rerun(scripts_multi, target=TARGET + timedelta(days=1))
    assert listed(alice)[0]["status"] == "stale"
    fourth = work(scripts_multi)
    assert fourth is not None and fourth["asOf"] == (TARGET + timedelta(days=1)).isoformat()


def test_failures_are_retried_three_times(scripts_multi: Multi) -> None:
    add_script(scripts_multi.alice)
    add_column(scripts_multi.alice)
    finish(scripts_multi, [val("AAA", 1.0)])
    rerun(scripts_multi, target=TARGET + timedelta(days=1))
    for attempt in range(sx.MAX_ATTEMPTS):
        job = work(scripts_multi)
        assert job is not None, attempt
        assert post(scripts_multi, job, values=[val("BBB", 2.0)]).status_code == 200
        assert post(scripts_multi, job, done=True, error="boom").status_code == 200
        col = listed(scripts_multi.alice)[0]
        assert col["status"] == "error" and col["error"] == "boom" and col["covered"] == 1
        assert value_rows(scripts_multi) == 1  # the previous key's values only
        assert work(scripts_multi) is None  # not before an hour
        assert post(scripts_multi, job, done=True).status_code == 409
        age(scripts_multi, sx.RETRY_AFTER)
    assert work(scripts_multi) is None


def test_results_are_validated(scripts_multi: Multi) -> None:
    add_script(scripts_multi.alice)
    add_column(scripts_multi.alice)
    job = work(scripts_multi)
    assert job is not None
    assert post(scripts_multi, job, values=[val("ZZZ", 1.0)]).status_code == 422
    for bad in ("NaN", "Infinity"):
        raw = (
            f'{{"columnId":"{job["columnId"]}","ownerId":"{job["ownerId"]}","key":"{job["key"]}",'
            f'"values":[{{"symbol":"AAA","value":{bad},"prev":null}}],'
            '"failed":0,"done":true,"error":null}'
        )
        res = scripts_multi.new_client().post(
            f"{BASE}/results",
            content=raw,
            headers={**SVC, "content-type": "application/json"},
        )
        assert res.status_code == 422, res.text
    many = [val(f"S{i}", 1.0) for i in range(201)]
    assert post(scripts_multi, job, values=many).status_code == 422
    assert post(scripts_multi, job, columnId="nope").status_code == 409
    assert post(scripts_multi, job, key="0" * 64).status_code == 409
    assert value_rows(scripts_multi) == 0


def test_deleted_script_and_deleted_user(scripts_multi: Multi) -> None:
    alice = scripts_multi.alice
    add_script(alice)
    col = add_column(alice)
    finish(scripts_multi, [val("AAA", 1.0)])
    assert alice.delete("/api/user-scripts/s1").status_code == 204
    got = listed(alice)[0]
    assert got["status"] == "error" and got["error"] == "script was deleted"
    assert got["scriptName"] is None and got["covered"] == 1
    assert work(scripts_multi) is None
    assert symbols(scan(alice, filter=rule(col["fieldId"], ">", 0))) == ["AAA"]
    with system_session(engine_of(scripts_multi.root)) as s:
        user = s.get(m.User, scripts_multi.ids["alice"])
        s.delete(user)
        s.commit()
        assert s.scalar(select(func.count()).select_from(m.ScreenerScriptColumn)) == 0
    assert value_rows(scripts_multi) == 0


# ------------------------------------------------------------------------ bars


def test_bars_are_completed_daily_bars(scripts_multi: Multi) -> None:
    def ts(day: date) -> int:
        return int(datetime(day.year, day.month, day.day, 14, 30, tzinfo=UTC).timestamp())

    as_of = TARGET
    with system_session(engine_of(scripts_multi.root)) as s:
        for i in range(-2, sx.BARS_PER_SYMBOL + 5):
            day = as_of - timedelta(days=i)
            add_bar(s, "AAA", ts(day), float(i + 10))
        add_bar(s, "AAA", ts(as_of) + 1, 999.0, interval="1h")
        add_bar(s, "AAA", ts(as_of) + 2, 999.0, prepost=True)
        s.commit()
    res = scripts_multi.new_client().get(
        f"{BASE}/bars", params={"symbols": "aaa,BBB", "asOf": as_of.isoformat()}, headers=SVC
    )
    assert res.status_code == 200, res.text
    out = res.json()
    assert list(out) == ["series"] and list(out["series"]) == ["AAA", "BBB"]
    series = out["series"]["AAA"]
    assert series["timezone"] == "America/New_York"
    assert len(series["time"]) == sx.BARS_PER_SYMBOL
    assert series["time"][-1] == ts(as_of) and series["close"][-1] == 10.0
    assert series["time"] == sorted(series["time"])
    too_many = ",".join(f"S{i}" for i in range(sx.MAX_BAR_SYMBOLS + 1))
    res = scripts_multi.new_client().get(
        f"{BASE}/bars", params={"symbols": too_many, "asOf": as_of.isoformat()}, headers=SVC
    )
    assert res.status_code == 422


def test_bars_carry_each_symbols_zone(scripts_multi: Multi) -> None:
    ts = int(datetime(TARGET.year, TARGET.month, TARGET.day, 1, tzinfo=UTC).timestamp())
    with system_session(engine_of(scripts_multi.root)) as s:
        for sym in SYMBOLS:
            add_bar(s, sym, ts - 86400, 1.0)
        s.add(m.SymbolMeta(symbol="AAA", data={"timezone": "Europe/London"}, fetched_at=NOW))
        s.execute(
            update(m.ScreenerSymbol).where(m.ScreenerSymbol.symbol == "BBB").values(cls="crypto")
        )
        s.commit()
    res = scripts_multi.new_client().get(
        f"{BASE}/bars",
        params={"symbols": "AAA,BBB,CCC", "asOf": TARGET.isoformat()},
        headers=SVC,
    )
    zones = {k: v["timezone"] for k, v in res.json()["series"].items()}
    assert zones == {"AAA": "Europe/London", "BBB": "UTC", "CCC": "America/New_York"}


def test_bars_carry_each_symbols_session(scripts_multi: Multi) -> None:
    ts = int(datetime(TARGET.year, TARGET.month, TARGET.day, 1, tzinfo=UTC).timestamp())
    stored = {
        "AAA": ("stocks", {"timezone": "America/New_York", "session": "0930-1600"}),
        "BTC-USD": ("crypto", {"timezone": "UTC", "session": "0000-2359"}),
        "GC=F": ("commodities", {"timezone": "America/New_York", "session": "1800-1700"}),
    }
    with system_session(engine_of(scripts_multi.root)) as s:
        for sym, (cls, data) in stored.items():
            if s.get(m.ScreenerSymbol, sym) is None:
                add_symbol(s, sym, 10, cls=cls)
            add_bar(s, sym, ts - 86400, 1.0)
            s.add(m.SymbolMeta(symbol=sym, data=data, fetched_at=NOW))
        add_bar(s, "CCC", ts - 86400, 1.0)
        s.commit()
    res = scripts_multi.new_client().get(
        f"{BASE}/bars",
        params={"symbols": "AAA,BTC-USD,GC=F,CCC", "asOf": TARGET.isoformat()},
        headers=SVC,
    )
    assert res.status_code == 200, res.text
    sessions = {k: v["session"] for k, v in res.json()["series"].items()}
    assert sessions == {
        "AAA": "0930-1600",
        "BTC-USD": "0000-2359",
        "GC=F": "1800-1700",
        "CCC": "0930-1600",
    }


def add_bar(
    s: Session, symbol: str, ts: int, close: float, interval: str = "1d", prepost: bool = False
) -> None:
    s.add(
        m.Bar(
            symbol=symbol,
            interval=interval,
            prepost=prepost,
            ts=ts,
            open=close,
            high=close,
            low=close,
            close=close,
            adj_close=close,
            volume=1.0,
        )
    )


def test_crypto_leaves_out_the_forming_day() -> None:
    now = datetime(2026, 7, 10, 15, tzinfo=UTC)
    midnight = int(datetime(2026, 7, 10, tzinfo=UTC).timestamp())
    assert sx.bars_cutoff(date(2026, 7, 10), "UTC", now, crypto=True) == midnight
    assert sx.bars_cutoff(date(2026, 7, 9), "UTC", now, crypto=True) == midnight


# ------------------------------------------------------------------------ scan


def test_fields_scan_sort_cross_and_cache(scripts_multi: Multi) -> None:
    alice = scripts_multi.alice
    add_script(alice)
    col = add_column(alice, name="Line 20")
    fid = col["fieldId"]
    fields = {f["id"]: f for f in alice.get("/api/screener/fields").json()["fields"]}
    mine = fields[fid]
    assert mine["category"] == "script" and mine["type"] == "number" and mine["crossable"]
    assert mine["label"] == "Line 20" and mine["available"] and fields["last"]["label"] is None
    assert mine["ops"] == [">", "<", ">=", "<=", "between", "crossesAbove", "crossesBelow"]

    before = scan(alice, sort={"field": fid}, fields=[fid])
    assert [r["values"][fid] for r in before.json()["rows"]] == [None, None, None]
    # AAA crossed above 100 and its own last; CCC has no value.
    finish(scripts_multi, [val("AAA", 100.5, 99.0), val("BBB", 50.0, 120.0)])
    after = scan(alice, sort={"field": fid}, fields=[fid])
    assert after.headers["etag"] != before.headers["etag"]
    assert symbols(after) == ["AAA", "BBB", "CCC"]
    assert symbols(scan(alice, sort={"field": fid, "dir": "asc"})) == ["BBB", "AAA", "CCC"]
    assert symbols(scan(alice, filter=rule(fid, "between", [40, 60]))) == ["BBB"]
    assert symbols(scan(alice, filter=rule(fid, "<=", 100.5), sort={"field": fid})) == [
        "AAA",
        "BBB",
    ]
    assert symbols(scan(alice, filter=rule(fid, "crossesAbove", 100))) == ["AAA"]
    assert symbols(scan(alice, filter=rule(fid, "crossesBelow", {"field": "last"}))) == ["BBB"]
    # last: 100 -> 101 (AAA), 102 (BBB); it crosses above BBB's line only from below.
    assert symbols(scan(alice, filter=rule("last", "crossesAbove", {"field": fid}))) == ["BBB"]
    assert symbols(scan(alice, filter=rule(fid, "<", {"field": "last"}))) != []
    res = scan(alice, filter=rule(fid, "crossesAbove", {"field": "volume"}))
    assert res.status_code == 422

    etag = after.headers["etag"]
    alice.put(f"{BASE}/{col['id']}", json=body(name="Renamed"))
    edited = scan(alice, sort={"field": fid}, fields=[fid])
    assert edited.headers["etag"] != etag
    assert alice.delete(f"{BASE}/{col['id']}").status_code == 204
    assert value_rows(scripts_multi) == 0
    gone = scan(alice, sort={"field": fid}, fields=[fid])
    assert gone.status_code == 422 and "deleted" in gone.json()["detail"]["message"]


def test_formulas_and_screen_alerts_refuse_script_fields(scripts_multi: Multi) -> None:
    alice = scripts_multi.alice
    add_script(alice)
    fid = add_column(alice)["fieldId"]
    res = scan(
        alice,
        filter={"op": "and", "rules": [{"formula": f"{fid} + 1", "op": ">", "value": 0}]},
    )
    assert res.status_code == 422
    assert "script columns cannot be used in formulas" in res.json()["detail"]["message"]
    assert scan(alice, fields=[f"={fid}"]).status_code == 422

    spec = {
        "schemaVersion": 1,
        "universe": {"kind": "class", "cls": "stocks"},
        "filter": rule(fid, ">", 0),
        "sort": {"field": fid, "dir": "desc"},
        "columns": [fid, "last"],
    }
    url = "/api/screener/screens"
    on = {"enabled": True}
    refused = alice.post(url, json={"id": "sc1", "name": "n", "spec": spec, "alert": on})
    assert refused.status_code == 422 and "script columns" in refused.json()["detail"]
    saved = alice.post(url, json={"id": "sc1", "name": "n", "spec": spec})
    assert saved.status_code == 201, saved.text
    assert alice.patch(f"{url}/sc1", json={"alert": on}).status_code == 422
    plain = {**spec, "filter": None, "sort": {"field": "last", "dir": "desc"}}
    assert alice.patch(f"{url}/sc1", json={"spec": plain, "alert": on}).status_code == 200
    assert alice.patch(f"{url}/sc1", json={"spec": spec}).status_code == 422
    assert alice.put(f"{url}/sc1", json={"name": "n", "spec": spec, "alert": on}).status_code == 422
    bad = {**spec, "sort": {"field": "script:../x", "dir": "desc"}}
    assert alice.post(url, json={"name": "n", "spec": bad}).status_code == 422


def test_screen_alert_job_skips_script_screens(
    scripts_multi: Multi, caplog: pytest.LogCaptureFixture
) -> None:
    from tickerglass_api.services.screener.alerts import evaluate_screens

    alice = scripts_multi.alice
    spec = {
        "schemaVersion": 1,
        "universe": {"kind": "class", "cls": "stocks"},
        "filter": None,
        "sort": {"field": "last", "dir": "desc"},
    }
    res = alice.post(
        "/api/screener/screens",
        json={"id": "sc1", "name": "n", "spec": spec, "alert": {"enabled": True}},
    )
    assert res.status_code == 201
    state = scripts_multi.root.app.state  # type: ignore[attr-defined]
    with system_session(engine_of(scripts_multi.root)) as s:
        s.execute(update(m.Screen).values(spec={**spec, "filter": rule("script:gone", ">", 0)}))
        s.commit()
        fired = evaluate_screens(
            s,
            state.settings,
            as_of=TARGET,
            hub=state.live_hub,
            dispatcher=state.dispatcher,
            now=NOW,
        )
        assert fired == 0
        assert s.scalar(select(func.count()).select_from(m.ScreenState)) == 0
    assert "script columns are not supported" in caplog.text


def test_field_operands_in_every_direction(scripts_multi: Multi) -> None:
    alice = scripts_multi.alice
    add_script(alice)
    one = add_column(alice, name="One")["fieldId"]
    finish(scripts_multi, [val("AAA", 90.0, 110.0), val("BBB", 200.0, 50.0), val("CCC", None)])
    two = add_column(alice, name="Two", inputs={"length": 3})["fieldId"]
    finish(scripts_multi, [val("AAA", 80.0, 120.0), val("BBB", None), val("CCC", 1.0, 1.0)])

    def match(field: str, op: str, value: Any) -> list[str]:
        return sorted(symbols(scan(alice, filter=rule(field, op, value))))

    # last: 101 / 102 / 103, previous 100. CCC's value of `one` is NULL, BBB's of `two`.
    assert match("last", ">", {"field": one}) == ["AAA"]
    assert match(one, "<", {"field": "last"}) == ["AAA"]
    assert match("last", "crossesAbove", {"field": one}) == ["AAA"]
    assert match(one, "crossesBelow", {"field": "last"}) == ["AAA"]
    assert match("last", "abovePct", {"field": one, "pct": 10}) == ["AAA"]
    assert match("last", "belowPct", {"field": one, "pct": 10}) == ["BBB"]
    # Another dimension (percent, oscillator, volume) is fine against a script.
    assert match(one, ">", {"field": "chg1d"}) == []
    assert match(one, ">=", {"field": "rsi14"}) == []
    # Script against script: only rows where both have a value.
    assert match(one, ">", {"field": two}) == ["AAA"]
    assert match(two, "<", {"field": one}) == ["AAA"]
    # previous 110 <= 120 and now 90 > 80; the reverse direction is a cross below.
    assert match(one, "crossesAbove", {"field": two}) == ["AAA"]
    assert match(two, "crossesBelow", {"field": one}) == ["AAA"]
    assert match(two, "crossesAbove", {"field": one}) == []

    for field, value in (
        (one, "nextEarnings"),
        ("nextEarnings", one),
        (one, "sector"),
        (one, "newHi52"),
        (one, "smaCross"),
        (one, one),
    ):
        res = scan(alice, filter=rule(field, ">", {"field": value}))
        assert res.status_code == 422, (field, value)
    # Built-ins among themselves keep the equal-dimension rule.
    assert scan(alice, filter=rule("last", ">", {"field": "rsi14"})).status_code == 422
    assert scan(alice, filter=rule(one, "abovePct", {"field": "last", "pct": 1})).status_code == 422


def test_same_date_rerun_recomputes_and_fills_symbols(scripts_multi: Multi) -> None:
    add_script(scripts_multi.alice)
    add_column(scripts_multi.alice)
    first = finish(scripts_multi, [val("AAA", 1.0)])
    assert work(scripts_multi) is None
    rerun(scripts_multi, status="partial")
    assert listed(scripts_multi.alice)[0]["status"] == "stale"
    second = finish(scripts_multi, [val("AAA", 1.0), val("BBB", 2.0)])
    assert second["key"] != first["key"] and second["asOf"] == first["asOf"]
    assert listed(scripts_multi.alice)[0]["covered"] == 2


def test_runs_of_another_provider_give_no_work(scripts_multi: Multi) -> None:
    add_script(scripts_multi.alice)
    add_column(scripts_multi.alice)
    job = work(scripts_multi)
    assert job is not None
    with system_session(engine_of(scripts_multi.root)) as s:
        s.execute(update(m.ScreenerRun).values(provider="other"))
        s.commit()
    assert work(scripts_multi) is None
    assert post(scripts_multi, job, done=True).status_code == 409


@pytest.mark.parametrize("how", ["clear", "switch"])
def test_cache_wipe_drops_values_until_a_newer_run(scripts_multi: Multi, how: str) -> None:
    alice = scripts_multi.alice
    add_script(alice)
    col = add_column(alice)
    finish(scripts_multi, [val("AAA", 1.0)])
    engine = engine_of(scripts_multi.root)
    if how == "clear":
        res = scripts_multi.owner.post("/api/server/cache/clear")
        assert res.status_code == 200, res.text
    else:
        ensure_cache_source(engine, "one")
        assert ensure_cache_source(engine, "two")
        with system_session(engine) as s:  # the switch also wiped the snapshots
            for sym in SYMBOLS:
                add_snap(s, sym)
            s.commit()
    assert value_rows(scripts_multi) == 0
    got = listed(alice)[0]
    assert got["status"] == "waiting" and got["computedAt"] is None and got["covered"] == 0
    assert work(scripts_multi) is None
    rerun(scripts_multi)
    job = work(scripts_multi)
    assert job is not None and job["columnId"] == col["id"]


def test_abandoned_claims_count_as_attempts(scripts_multi: Multi) -> None:
    add_script(scripts_multi.alice)
    add_column(scripts_multi.alice)
    finish(scripts_multi, [val("AAA", 1.0)])
    rerun(scripts_multi, target=TARGET + timedelta(days=1))
    for attempt in range(sx.MAX_ATTEMPTS):
        job = work(scripts_multi)
        assert job is not None, attempt
        # Progress does not reset the count.
        assert post(scripts_multi, job, values=[val("BBB", 2.0)]).status_code == 200
        age(scripts_multi, sx.CLAIM_TTL)
    assert work(scripts_multi) is None
    got = listed(scripts_multi.alice)[0]
    assert got["status"] == "error" and got["error"] == "the run did not finish"
    assert got["covered"] == 1 and value_rows(scripts_multi) == 1
    assert post(scripts_multi, job).status_code == 409
    age(scripts_multi, sx.RETRY_AFTER)
    assert work(scripts_multi) is None


def test_error_text_is_cleaned(scripts_multi: Multi) -> None:
    add_script(scripts_multi.alice)
    add_column(scripts_multi.alice)
    job = work(scripts_multi)
    assert job is not None
    assert post(scripts_multi, job, error="a\x00b\x1b\nc" + "x" * 900).status_code == 200
    error = listed(scripts_multi.alice)[0]["error"]
    assert error.startswith("a b  c") and len(error) == 500


def test_only_an_owners_first_columns_are_served(scripts_multi: Multi) -> None:
    add_script(scripts_multi.alice)
    for _ in range(sx.MAX_COLUMNS):
        finish_new = add_column(scripts_multi.alice)
        finish(scripts_multi, [])
    with system_session(engine_of(scripts_multi.root)) as s:
        row = s.get(m.ScreenerScriptColumn, finish_new["id"])
        assert row is not None
        s.add(
            m.ScreenerScriptColumn(
                owner_id=row.owner_id,
                id="extra",
                script_id="s1",
                output="line",
                inputs={},
                name="over the cap",
                failed=0,
                attempts=0,
                created_at=datetime.now(UTC),
            )
        )
        s.commit()
    assert work(scripts_multi) is None


def test_import_switches_off_alerts_on_script_screens(scripts_multi: Multi) -> None:
    spec = {
        "schemaVersion": 1,
        "universe": {"kind": "class", "cls": "stocks"},
        "filter": rule("script:gone", ">", 0),
        "sort": {"field": "last", "dir": "desc"},
    }
    bundle = {
        "version": 1,
        "app": "tickerglass",
        "screens": [{"id": "imp", "name": "n", "spec": spec, "alert": {"enabled": True}}],
    }
    res = scripts_multi.alice.post("/api/import", json=bundle)
    assert res.status_code == 200, res.text
    got = scripts_multi.alice.get("/api/screener/screens/imp").json()
    assert got["alert"]["enabled"] is False


def test_heartbeat_can_say_the_screener_is_off(scripts_multi: Multi) -> None:
    for screener, online in ((False, False), (True, True)):
        beat = {
            "version": "1",
            "startedAt": NOW.isoformat(),
            "series": 0,
            "liveSymbols": 0,
            "polledSeries": 0,
            "screener": screener,
        }
        service = scripts_multi.new_client()
        res = service.post("/api/alerts/service/heartbeat", json=beat, headers=SVC)
        assert res.status_code == 204, res.text
        assert scripts_multi.alice.get(BASE).json()["serviceOnline"] is online


def test_stale_flag_and_swap_during_a_scan(
    scripts_multi: Multi, monkeypatch: pytest.MonkeyPatch
) -> None:
    alice = scripts_multi.alice
    add_script(alice)
    col = add_column(alice)
    fid = col["fieldId"]

    def field() -> dict[str, Any]:
        fields = alice.get("/api/screener/fields").json()["fields"]
        out: dict[str, Any] = next(f for f in fields if f["id"] == fid)
        return out

    assert field()["stale"] is False
    finish(scripts_multi, [val("AAA", 1.0)])
    assert field()["stale"] is False
    rerun(scripts_multi)
    assert field()["stale"] is True

    # A run that swaps after the scan loaded the column, before it queries.
    init = query.ScriptScope.__init__

    def swapping(self: query.ScriptScope, session: Session, refs: list[str]) -> None:
        init(self, session, refs)
        monkeypatch.setattr(query.ScriptScope, "__init__", init)
        finish(scripts_multi, [val("BBB", 2.0)])

    with system_session(engine_of(scripts_multi.root)) as s:
        scope_to_owner(owned := Session(s.get_bind()), scripts_multi.ids["alice"])
        with owned:
            monkeypatch.setattr(query.ScriptScope, "__init__", swapping)
            res = query.run_scan(
                owned,
                ScanRequest.model_validate(
                    {
                        "universe": {"kind": "symbols", "symbols": SYMBOLS},
                        "filter": rule(fid, ">", 0),
                    }
                ),
                settings=scripts_multi.root.app.state.settings,  # type: ignore[attr-defined]
                now=NOW,
            )
    assert [r.symbol for r in res.rows] == ["BBB"] and res.total == 1


def test_bars_session_without_stored_metadata(scripts_multi: Multi) -> None:
    expected = {
        "AAA": ("stocks", "America/New_York", "0930-1600"),
        "VOD.L": ("stocks", "Europe/London", "0800-1630"),
        "BTC-USD": ("crypto", "UTC", "0000-2359"),
        "EURUSD=X": ("commodities", "America/New_York", "0000-2359"),
        "GC=F": ("commodities", "America/New_York", None),
    }
    with system_session(engine_of(scripts_multi.root)) as s:
        for sym, (cls, _, _) in expected.items():
            if s.get(m.ScreenerSymbol, sym) is None:
                add_symbol(s, sym, 10, cls=cls)
            if sym != "AAA":
                add_bar(s, sym, OLD_TS, 1.0)
        s.commit()
    res = scripts_multi.new_client().get(
        f"{BASE}/bars",
        params={"symbols": ",".join(expected), "asOf": TARGET.isoformat()},
        headers=SVC,
    )
    assert res.status_code == 200, res.text
    got = {k: (v["timezone"], v["session"]) for k, v in res.json()["series"].items()}
    assert got == {k: (zone, hours) for k, (_, zone, hours) in expected.items()}


@pytest.mark.parametrize(("status", "done"), [("partial", 0), ("done", 0)])
def test_runs_without_a_refreshed_symbol_change_nothing(
    scripts_multi: Multi, status: str, done: int
) -> None:
    add_script(scripts_multi.alice)
    add_column(scripts_multi.alice)
    finish(scripts_multi, [val("AAA", 1.0)])
    rerun(scripts_multi, status=status, target=TARGET + timedelta(days=1))
    with system_session(engine_of(scripts_multi.root)) as s:
        newest = s.scalar(select(func.max(m.ScreenerRun.id)))
        s.execute(
            update(m.ScreenerRun).where(m.ScreenerRun.id == newest).values(done=done, failed=3)
        )
        s.commit()
    assert work(scripts_multi) is None
    assert listed(scripts_multi.alice)[0]["status"] == "ready"


def test_a_result_without_any_stored_bar_is_not_published(scripts_multi: Multi) -> None:
    add_script(scripts_multi.alice)
    add_column(scripts_multi.alice)
    job = work(scripts_multi)
    assert job is not None
    with system_session(engine_of(scripts_multi.root)) as s:
        s.execute(delete(m.Bar))
        s.commit()
    res = post(scripts_multi, job, values=[val("AAA", None)], done=True)
    assert res.status_code == 200, res.text
    got = listed(scripts_multi.alice)[0]
    assert got["status"] == "error" and got["error"] == "no daily prices are stored yet"
    assert got["computedAt"] is None and value_rows(scripts_multi) == 0
    age(scripts_multi, sx.RETRY_AFTER)
    assert work(scripts_multi) is not None
