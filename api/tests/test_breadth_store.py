"""Writing breadth rows (services/breadth/store.py): a shorter bar window never erases history."""

from collections.abc import Iterator
from datetime import UTC, date, datetime, timedelta
from pathlib import Path

import pytest
from sqlalchemy import Engine

from tickerglass_api.db import make_engine, run_migrations
from tickerglass_api.services.breadth.compute import SymbolSeries, compute_counts
from tickerglass_api.services.breadth.store import BreadthStore

NOW = datetime(2026, 12, 29, tzinfo=UTC)
DAYS = [date(2025, 1, 1) + timedelta(days=i) for i in range(330)]


@pytest.fixture
def engine(tmp_path: Path) -> Iterator[Engine]:
    url = f"sqlite:///{tmp_path}/b.db"
    run_migrations(url)
    made = make_engine(url)
    yield made
    made.dispose()


@pytest.mark.parametrize("dialect", ["sqlite", "other"])  # upsert and read-and-merge
def test_a_sliding_window_keeps_the_history(
    engine: Engine, monkeypatch: pytest.MonkeyPatch, dialect: str
) -> None:
    monkeypatch.setattr(engine.dialect, "name", dialect)
    closes = {f"S{k}": [100.0 + i + (i * (k + 3)) % 11 for i in range(len(DAYS))] for k in range(4)}

    def counts(first: int, last: int) -> list:  # type: ignore[type-arg]
        window = {s: SymbolSeries(DAYS[first:last], c[first:last]) for s, c in closes.items()}
        return compute_counts(window, len(closes))

    store = BreadthStore(engine)
    store.write("X", counts(0, 320), NOW)
    before = {r.day: r for r in store.counts("X")}
    store.write("X", counts(10, 330), NOW + timedelta(days=1))
    after = {r.day: r for r in store.counts("X")}
    for day, row in before.items():
        assert after[day] == row, day
    assert after[DAYS[-1]].n200 == after[DAYS[-1]].n52 == 4  # new days are stored
