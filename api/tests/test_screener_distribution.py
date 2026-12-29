"""`POST /api/screener/distribution`: histograms and per-rule counts of the screener page."""

from collections.abc import Iterator
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient
from test_screener_query import TARGET
from test_screener_routes import UNIVERSE, ScreenProvider, make_client, seed, session_of

from tickerglass_api.routes import screener as routes
from tickerglass_api.services.screener.job import ScreenerJob
from tickerglass_api.services.screener.query import HISTOGRAM_BINS, histogram

URL = "/api/screener/distribution"


@pytest.fixture
def client(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Iterator[TestClient]:
    monkeypatch.setattr(ScreenerJob, "target_date", lambda self, now=None: TARGET)
    routes._distribution_cache.clear()
    provider = ScreenProvider()
    with make_client(tmp_path, provider) as c:
        with session_of(c) as s:
            seed(s)
        provider.calls.clear()
        yield c
        assert provider.calls == []


def post(client: TestClient, **body: Any) -> Any:
    return client.post(URL, json={"universe": UNIVERSE, **body})


def rules(*items: tuple[str, str, Any], op: str = "and") -> dict[str, Any]:
    return {"op": op, "rules": [{"field": f, "op": o, "value": v} for f, o, v in items]}


def test_counts_follow_the_rules_in_order(client: TestClient) -> None:
    res = post(client, filter=rules(("last", ">", 10), ("rsi14", "<", 30)), fields=["rsi14"])
    assert res.status_code == 200, res.text
    body = res.json()
    assert body["universe"] == 3
    assert body["counts"] == [2, 1]
    rsi = body["fields"]["rsi14"]
    assert (rsi["min"], rsi["max"], rsi["log"]) == (28.0, 72.0, False)
    assert len(rsi["bins"]) == HISTOGRAM_BINS and sum(rsi["bins"]) == 2


def test_nested_group_is_one_step_and_or_root_has_no_steps(client: TestClient) -> None:
    nested = {"op": "and", "rules": [rules(("rsi14", "<", 30), ("rsi14", ">", 70), op="or")]}
    assert post(client, filter=nested).json()["counts"] == [2]
    either = rules(("rsi14", "<", 30), ("rsi14", ">", 70), op="or")
    assert post(client, filter=either).json()["counts"] == []
    assert post(client).json() == {"universe": 3, "counts": [], "fields": {}}


def test_invalid_requests_report_like_a_scan(client: TestClient) -> None:
    res = post(client, fields=["nope"])
    assert res.status_code == 422 and res.json()["detail"]["code"] == "unknown_field"
    res = post(client, fields=["sector"])
    assert res.status_code == 422 and res.json()["detail"]["code"] == "bad_value"
    res = post(client, filter=rules(("rsi14", "?", 1)))
    assert res.status_code == 422 and res.json()["detail"]["code"] == "bad_op"


def test_histogram_bins_outliers_at_the_edges_and_uses_a_log_scale() -> None:
    assert histogram([]) is None
    wide = histogram([1.0, 10.0, 100.0, 1000.0])
    assert wide is not None and wide.log and sum(wide.bins) == 4
    assert wide.bins[0] == 1 and wide.bins[-1] == 1
    flat = histogram([5.0, 5.0])
    assert flat is not None and flat.max > flat.min and flat.bins[0] == 2
