"""Imported data (`LOCAL:` symbols, docs/design/local-bars.md): CSV parsing, the
`/api/local` routes, reading through the market routes and never asking the provider."""

import time
import tracemalloc
from collections.abc import Callable, Iterator
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any
from zoneinfo import ZoneInfo

import pandas as pd
import pytest
from alembic import command
from fastapi.testclient import TestClient
from httpx2 import Response
from multiuser import Multi
from sqlalchemy import create_engine, inspect
from sqlalchemy.orm import Session
from test_userdata import alembic_config

from tickerglass_api.app import create_app
from tickerglass_api.intervals import INTERVALS
from tickerglass_api.localns import is_local, is_local_symbol
from tickerglass_api.models import Base, LocalSymbol
from tickerglass_api.providers.base import BAR_COLUMNS, ProviderUnsupported, UpstreamUnavailable
from tickerglass_api.providers.demo import DemoProvider
from tickerglass_api.providers.resample import resample_bars
from tickerglass_api.routes import local as local_routes
from tickerglass_api.services import local as local_service
from tickerglass_api.services import local_csv
from tickerglass_api.services.cache_source import ensure_cache_source
from tickerglass_api.services.local_csv import ImportRefused, ParsedCsv, parse_csv
from tickerglass_api.services.market import MarketService
from tickerglass_api.services.screener.universe import tracked_symbols
from tickerglass_api.settings import Settings

NY = ZoneInfo("America/New_York")
SYMBOL = "LOCAL:ACME"
URL = f"/api/local/symbols/{SYMBOL}/bars"
CSV = {"Content-Type": "text/csv"}


def ts(y: int, mo: int, d: int, h: int = 0, mi: int = 0, tz: Any = UTC) -> int:
    return int(datetime(y, mo, d, h, mi, tzinfo=tz).timestamp())


def parse(text: str, **kw: Any) -> ParsedCsv:
    kw.setdefault("intraday", False)
    kw.setdefault("zone", ZoneInfo("UTC"))
    return parse_csv(text.encode(), **kw)


def daily_csv(days: int, start: datetime = datetime(2026, 1, 5)) -> str:
    """Weekday bars; close is 100, 101, ..."""
    lines = ["Date,Open,High,Low,Close,Volume"]
    day = start
    n = 0
    while n < days:
        if day.weekday() < 5:
            c = 100 + n
            lines.append(f"{day:%Y-%m-%d},{c - 1},{c + 2},{c - 2},{c},{1000 + n}")
            n += 1
        day += timedelta(days=1)
    return "\n".join(lines)


def minute_csv(days: int = 3, bars: int = 120, step: int = 1) -> str:
    """`bars` bars of `step` minutes per day from 09:30, from Monday 2026-01-05."""
    lines = ["time,open,high,low,close,volume"]
    n = 0
    for d in range(days):
        first = datetime(2026, 1, 5 + d, 9, 30)
        for i in range(bars):
            at = first + timedelta(minutes=i * step)
            lines.append(f"{at:%Y-%m-%d %H:%M},{n},{n + 2},{n - 1},{n + 1},10")
            n += 1
    return "\n".join(lines)


def post(
    client: TestClient,
    text: str,
    symbol: str = SYMBOL,
    headers: dict[str, str] | None = None,
    **params: Any,
) -> Response:
    params.setdefault("interval", "1d")
    return client.post(
        f"/api/local/symbols/{symbol}/bars",
        params=params,
        content=text.encode(),
        headers=headers or CSV,
    )


def load(client: TestClient, text: str, symbol: str = SYMBOL, **params: Any) -> dict[str, Any]:
    res = post(client, text, symbol, **params)
    assert res.status_code == 200, res.text
    out: dict[str, Any] = res.json()
    return out


def bars(client: TestClient, symbol: str = SYMBOL, **params: Any) -> dict[str, Any]:
    res = client.get("/api/bars", params={"symbol": symbol, **params})
    assert res.status_code == 200, res.text
    out: dict[str, Any] = res.json()
    return out


class StrictProvider(DemoProvider):
    """The demo provider, recording every call that names an imported symbol (and failing
    it). `down` makes quotes and search fail like an outage."""

    def __init__(self) -> None:
        super().__init__()
        self.leaks: list[tuple[str, Any]] = []
        self.calls: list[str] = []
        self.down = False

    def _check(self, method: str, *values: Any) -> None:
        self.calls.append(method)
        if any("LOCAL:" in str(v).upper() for v in values):
            self.leaks.append((method, values))
            raise AssertionError(f"{method} called with an imported symbol: {values}")

    def history(self, symbol: str, *args: Any, **kw: Any) -> pd.DataFrame:
        self._check("history", symbol)
        return super().history(symbol, *args, **kw)

    def symbol_info(self, symbol: str) -> dict[str, Any]:
        self._check("symbol_info", symbol)
        return super().symbol_info(symbol)

    def search(self, query: str, limit: int) -> list[dict[str, Any]]:
        self._check("search", query)
        if self.down:
            raise UpstreamUnavailable("down")
        return super().search(query, limit)

    def quotes(self, symbols: list[str]) -> list[dict[str, Any]]:
        self._check("quotes", *symbols)
        if self.down:
            raise UpstreamUnavailable("down")
        return super().quotes(symbols)

    def extended_quotes(self, symbols: list[str]) -> list[dict[str, Any]]:
        self._check("extended_quotes", *symbols)
        return super().extended_quotes(symbols)

    def events(self, symbol: str) -> dict[str, Any]:
        self._check("events", symbol)
        return super().events(symbol)

    def options(self, symbol: str, expiry: str | None) -> dict[str, Any]:
        self._check("options", symbol)
        return super().options(symbol, expiry)

    def news(self, symbol: str, limit: int) -> list[dict[str, Any]]:
        self._check("news", symbol)
        return [{"id": symbol, "title": "Headline", "url": "https://example.com", "time": 1}]

    def fundamentals(self, symbol: str) -> dict[str, Any]:
        self._check("fundamentals", symbol)
        return super().fundamentals(symbol)


@pytest.fixture
def provider() -> Iterator[StrictProvider]:
    prov = StrictProvider()
    yield prov
    assert prov.leaks == []


@pytest.fixture
def make_app(tmp_path: Path, provider: StrictProvider) -> Iterator[Callable[..., TestClient]]:
    clients: list[TestClient] = []

    def make(**settings: Any) -> TestClient:
        app = create_app(
            provider=provider,
            database_url=f"sqlite:///{tmp_path}/l{len(clients)}.db",
            settings_override=Settings(_env_file=None, **settings),  # type: ignore[call-arg]
        )
        client = TestClient(app)
        client.__enter__()
        clients.append(client)
        return client

    yield make
    for client in clients:
        client.__exit__(None, None, None)


@pytest.fixture
def api(make_app: Callable[..., TestClient]) -> TestClient:
    return make_app()


# ------------------------------------------------------------------ namespace


@pytest.mark.parametrize("name", ["LOCAL:A", "LOCAL:ACME.B_C-1", "LOCAL:" + "A" * 26])
def test_valid_names(name: str) -> None:
    assert is_local_symbol(name)


@pytest.mark.parametrize(
    "name",
    ["LOCAL:", "LOCAL:.A", "LOCAL:A..B", "LOCAL:A-", "LOCAL:a", "LOCAL:A B", "LOCAL:" + "A" * 27],
)
def test_invalid_names_stay_in_the_namespace(name: str) -> None:
    assert not is_local_symbol(name)
    assert is_local(name)


# ------------------------------------------------------------------ parsing


def test_minimal_file_fills_the_missing_columns() -> None:
    out = parse("Date,Close\n2026-01-05,10\n2026-01-06,-2.5\n")
    assert out.headers == ["Date", "Close"]
    assert out.columns == {"time": "Date", "close": "Close"}
    assert (out.rows, len(out.bars), out.duplicates, out.rejected) == (2, 2, 0, 0)
    assert out.bars.to_dict("records")[1] == {
        "ts": ts(2026, 1, 6),
        "open": -2.5,
        "high": -2.5,
        "low": -2.5,
        "close": -2.5,
        "adj_close": -2.5,
        "volume": 0.0,
    }


def test_semicolon_files_with_decimal_commas_and_thousands() -> None:
    out = parse(
        "DATE;o;H;l;Price;Adj Close;Vol\n"
        "13.01.2026;1.234,5;1.300;1.200;1.250,25;1.249;12.000\n"
        "14.01.2026;1,5;2;1;1,75;1,7;0\n"
    )
    first = out.bars.to_dict("records")[0]
    assert first["ts"] == ts(2026, 1, 13)
    assert (first["open"], first["high"], first["low"]) == (1234.5, 1300.0, 1200.0)
    assert (first["close"], first["adj_close"], first["volume"]) == (1250.25, 1249.0, 12000.0)
    assert out.bars["close"].tolist() == [1250.25, 1.75]


def test_semicolon_file_with_decimal_points() -> None:
    # "1.2345" can only be read with a decimal point, which settles the whole file.
    out = parse("date;close\n2026-01-05;1.234\n2026-01-06;1.2345\n")
    assert out.bars["close"].tolist() == [1.234, 1.2345]


@pytest.mark.parametrize(
    ("text", "closes", "volumes"),
    [
        # One number settles the mark of every column.
        ("date;close;volume\n2026-01-05;1,234.50;12,345\n", [1234.5], [12345]),
        ("date;close;volume\n2026-01-05;1.234,50;12.345\n", [1234.5], [12345]),
        ('date,close\n2026-01-05,"1,500"\n2026-01-06,"1,52"\n', [1.5, 1.52], [0, 0]),
        ('date,close,volume\n2026-01-05,"0,5","1.234.567"\n', [0.5], [1234567]),
        ("date\tclose\tvolume\n2026-01-05\t1,5\t1.000\n", [1.5], [1000]),
        ("date;close;volume\n2026-01-05;1.085;1,234,567\n", [1.085], [1234567]),
        # Nothing settles it: a decimal comma with `;`, else a decimal point.
        ("date;close;volume\n2026-01-05;1,085;12.345\n", [1.085], [12345]),
        ("date;close\n2026-01-05;1.085\n", [1085], [0]),
        ('date,close,volume\n2026-01-05,1.085,"12,345"\n', [1.085], [12345]),
        ("date\tclose\n2026-01-05\t1,085\n", [1085], [0]),
    ],
)
def test_the_decimal_mark_is_decided_once_per_file(
    text: str, closes: list[float], volumes: list[float]
) -> None:
    out = parse(text)
    assert out.rejected == 0
    assert (out.bars["close"].tolist(), out.bars["volume"].tolist()) == (closes, volumes)


@pytest.mark.parametrize(
    "text",
    [
        "date;close\n2026-01-05;1.085\n2026-01-06;1.09\n2026-01-07;1,5\n",
        'date,close\n2026-01-05,1.5\n2026-01-06,"1,5"\n',
        "date;close;volume\n2026-01-05;12,5;1,234,567\n",
    ],
)
def test_conflicting_decimal_marks_are_refused(text: str) -> None:
    with pytest.raises(ImportRefused, match="ambiguous decimal mark.*set decimal") as info:
        parse(text)
    assert info.value.status == 422 and info.value.headers[:2] == ["date", "close"]


def test_the_decimal_mark_can_be_set(api: TestClient) -> None:
    text = "date;close\n2026-01-05;1.085\n2026-01-06;1,5\n2026-01-07;1.09\n"
    res = post(api, text)
    assert res.status_code == 422 and res.json()["headers"] == ["date", "close"]
    assert "(line 3) needs a decimal comma" in res.json()["detail"]
    assert "(line 4) needs a decimal point" in res.json()["detail"]
    assert load(api, text, decimal="comma")["bars"] == 2
    assert bars(api)["c"] == [1085, 1.5]
    out = load(api, text, decimal="dot")
    assert out["errors"] == [{"line": 3, "message": "close is not a number"}]
    assert bars(api)["c"] == [1.085, 1.09]
    assert post(api, text, decimal="point").status_code == 422


def test_quoted_thousands_and_tab_delimiter() -> None:
    assert parse('date,close\n2026-01-05,"1,234,567.5"\n').bars["close"].tolist() == [1234567.5]
    assert parse("date\tclose\n2026-01-05\t1,234\n").bars["close"].tolist() == [1234.0]


@pytest.mark.parametrize("value", ['"1,23"', '"12,34.5"', "1_000", "abc", '"1,5"'])
def test_malformed_numbers_are_rejected(value: str) -> None:
    out = parse(f"date,close\n2026-01-05,{value}\n", decimal="dot")
    assert out.rejected == 1
    assert out.errors[0].message == "close is not a number"


def test_rows_are_rejected_with_their_line_and_reason() -> None:
    out = parse(
        "date,open,high,low,close,volume\n"
        "2026-01-05,1,2,0,1,1\n"
        "2026-01-06,1,2,0,nan,1\n"
        "2026-01-07,1,2,0,1,-1\n"
        "2026-01-08,1,1,2,1,1\n"
        "nonsense,1,2,0,1,1\n"
        "2026-02-30,1,2,0,1,1\n"
        "2026-01-09,1,2,0,,1\n"
        ",1,2,0,1,1\n"
        "\n"
        "1999,1,2,0,1,1\n"
    )
    assert (out.rows, len(out.bars), out.rejected) == (9, 1, 8)
    assert [(e.line, e.message) for e in out.errors] == [
        (3, "close is not finite"),
        (4, "volume is negative"),
        (5, "high is below low"),
        (6, "time is not recognised"),
        (7, "time is not a valid date"),
        (8, "close is missing"),
        (9, "time is missing"),
        (11, "time is not recognised"),
    ]


def test_only_the_first_errors_are_listed() -> None:
    out = parse("date,close\n" + "x,1\n" * 30)
    assert (out.rejected, len(out.errors)) == (30, local_csv.MAX_ERRORS)


def test_high_and_low_are_widened_and_duplicates_keep_the_last_row() -> None:
    out = parse(
        "date,open,high,low,close\n2026-01-05,1,2,1,1\n2026-01-05,10,9,8,7\n2026-01-06,5,4,,6\n"
    )
    assert out.duplicates == 1
    first, second = out.bars.to_dict("records")
    assert (first["open"], first["high"], first["low"], first["close"]) == (10, 10, 7, 7)
    assert (second["high"], second["low"]) == (6, 5)


def test_intraday_time_forms() -> None:
    out = parse(
        "ts,close\n"
        f"{ts(2026, 1, 5, 12)},1\n"
        f"{ts(2026, 1, 5, 13) * 1000},2\n"
        "2026-01-05 09:00,3\n"
        "2026-01-05T10:00:30.250,4\n"
        "2026-01-05T16:00:00Z,5\n"
        "2026-01-05T19:00:00+02:00,6\n"
        "20260105 13:00,7\n",
        intraday=True,
        zone=NY,
    )
    assert out.rejected == 0
    assert dict(zip(out.bars["ts"], out.bars["close"], strict=True)) == {
        ts(2026, 1, 5, 12): 1,
        ts(2026, 1, 5, 13): 2,
        ts(2026, 1, 5, 14): 3,
        ts(2026, 1, 5, 15) + 30: 4,
        ts(2026, 1, 5, 16): 5,
        ts(2026, 1, 5, 17): 6,
        ts(2026, 1, 5, 18): 7,
    }


def test_daily_bars_are_stamped_at_local_midnight() -> None:
    out = parse(
        "date,close\n2026-01-05,1\n20260106,2\n2026-01-07 16:00,3\n2026-01-09T02:00:00Z,4\n",
        zone=NY,
    )
    assert out.bars["ts"].tolist() == [ts(2026, 1, d, tz=NY) for d in (5, 6, 7, 8)]


@pytest.mark.parametrize(
    ("values", "order", "days"),
    [
        (["01/02/2026", "13/02/2026"], "auto", [(2, 1), (2, 13)]),
        (["01/02/2026", "01/13/2026"], "auto", [(1, 2), (1, 13)]),
        (["01-02-2026", "03-02-2026"], "mdy", [(1, 2), (3, 2)]),
        (["01.02.26", "03.02.26"], "dmy", [(2, 1), (2, 3)]),
        (["26/01/05", "26/01/06"], "ymd", [(1, 5), (1, 6)]),
        (["2026/01/05", "2026.1.6"], "auto", [(1, 5), (1, 6)]),
    ],
)
def test_date_orders(values: list[str], order: str, days: list[tuple[int, int]]) -> None:
    out = parse("date,close\n" + "".join(f"{v},1\n" for v in values), date_order=order)
    assert out.bars["ts"].tolist() == [ts(2026, m, d) for m, d in days]


@pytest.mark.parametrize(
    "values",
    [["01/02/2026", "03/04/2026"], ["13/02/2026", "02/13/2026"], ["13/02/26"]],
)
def test_undecidable_date_order_is_refused(values: list[str]) -> None:
    with pytest.raises(ImportRefused, match="ambiguous date order") as info:
        parse("date,close\n" + "".join(f"{v},1\n" for v in values))
    assert info.value.headers == ["date", "close"]
    assert info.value.status == 422


def test_columns_can_be_named() -> None:
    text = "When,Last Px,Close\n2026-01-05,5,6\n"
    with pytest.raises(ImportRefused, match="no time column"):
        parse(text)
    out = parse(text, columns={"time": "when", "close": "Last Px"})
    assert out.columns == {"time": "When", "close": "Last Px"}
    assert out.bars["close"].tolist() == [5]
    with pytest.raises(ImportRefused, match="no column 'Nope'"):
        parse(text, columns={"time": "Nope"})
    with pytest.raises(ImportRefused, match="no close column"):
        parse("date,volume\n2026-01-05,1\n")


def test_unreadable_files_are_refused(monkeypatch: pytest.MonkeyPatch) -> None:
    with pytest.raises(ImportRefused, match="empty"):
        parse("\n\n")
    for data in (
        b"date,close\n\xff,1\n",
        b"date,close\n" + b"2026-01-05,1\n" * 5000 + b"\xff,1\n",  # far past the first read
        "date,close\n".encode("utf-16") + b"\x00",
    ):
        with pytest.raises(ImportRefused, match="not UTF-8"):
            parse_csv(data, intraday=False, zone=UTC)
    assert len(
        parse_csv("date,close\n2026-01-05,1\n".encode("utf-16"), intraday=False, zone=UTC).bars
    )
    assert parse("﻿date,close\n2026-01-05,1\n").headers == ["date", "close"]
    monkeypatch.setattr(local_csv, "MAX_FILE_ROWS", 2)
    with pytest.raises(ImportRefused, match="more than 2 rows") as info:
        parse("date,close\n" + "2026-01-05,1\n" * 3)
    assert info.value.status == 413


def test_date_and_time_of_day_columns_are_combined() -> None:
    out = parse(
        "Time,Date,Close\n09:30,2026-01-05,1\n9:31:30,2026-01-05,2\n,2026-01-05,3\n"
        "soon,2026-01-05,4\n09:30,2026-01-06,5\n",
        intraday=True,
        zone=NY,
    )
    assert out.columns == {"time": "Date", "clock": "Time", "close": "Close"}
    assert out.bars["ts"].tolist() == [
        ts(2026, 1, 5, 9, 30, tz=NY),
        ts(2026, 1, 5, 9, 31, tz=NY) + 30,
        ts(2026, 1, 6, 9, 30, tz=NY),
    ]
    assert [(e.line, e.message) for e in out.errors] == [
        (4, "time of day is missing"),
        (5, "time is not recognised"),
    ]


def test_metatrader_export() -> None:
    header = "<DATE>\t<TIME>\t<OPEN>\t<HIGH>\t<LOW>\t<CLOSE>\t<TICKVOL>\t<VOL>\t<SPREAD>\n"
    out = parse(
        header
        + "2026.01.05\t00:00:00\t1\t3\t0\t2\t50\t7\t1\n"
        + "2026.01.05\t01:00:00\t2\t4\t1\t3\t60\t8\t1\n",
        intraday=True,
    )
    assert out.columns == {
        "time": "<DATE>",
        "clock": "<TIME>",
        "open": "<OPEN>",
        "high": "<HIGH>",
        "low": "<LOW>",
        "close": "<CLOSE>",
        "volume": "<VOL>",
    }
    assert out.bars["ts"].tolist() == [ts(2026, 1, 5), ts(2026, 1, 5, 1)]
    assert out.bars["volume"].tolist() == [7, 8]


@pytest.mark.parametrize(
    ("date", "clock"),
    [
        ("20260105", "093000"),
        ("20260105", "0930"),
        ("05/01/2026", "09:30"),
        ("2026-01-05", "09:30Z"),
    ],
)
def test_time_of_day_forms(date: str, clock: str) -> None:
    out = parse(f"date,time,close\n{date},{clock},1\n", intraday=True, date_order="dmy")
    assert out.bars["ts"].tolist() == [ts(2026, 1, 5, 9, 30)]


def test_daily_bars_ignore_the_time_of_day() -> None:
    out = parse("date,time,close\n2026-01-05,16:00,1\n2026-01-06,,2\n", zone=NY)
    assert out.bars["ts"].tolist() == [ts(2026, 1, d, tz=NY) for d in (5, 6)]


@pytest.mark.parametrize(
    ("header", "row", "used"),
    [
        # Full timestamps, or no times of day beside the dates: one column, as it is.
        ("date,time", "2026-01-05 09:30,16:00", "date"),
        ("date,time", f"2026-01-05 09:30,{ts(2026, 3, 1)}", "date"),
        ("time,volume", f"{ts(2026, 1, 5, 9, 30)},1", "time"),
        ("timestamp,volume", "2026-01-05 09:30,1", "timestamp"),
    ],
)
def test_a_single_time_column_is_used_as_it_is(header: str, row: str, used: str) -> None:
    out = parse(f"{header},close\n{row},1\n", intraday=True)
    assert "clock" not in out.columns and out.columns["time"] == used
    assert out.bars["ts"].tolist() == [ts(2026, 1, 5, 9, 30)]


@pytest.mark.parametrize(
    ("value", "day"),
    [
        # Midnight in its own offset, or a whole number of unix days: the date as written.
        ("2026-01-05T00:00:00Z", 5),
        ("2026-01-05 00:00+14:00", 5),
        ("2026-01-05T00:00:00.000-11:00", 5),
        (str(ts(2026, 1, 5)), 5),
        (str(ts(2026, 1, 5) * 1000), 5),
        # Any other instant is read in the symbol's zone.
        ("2026-01-05T00:00:01Z", 4),
        ("2026-01-05T00:00:00.5Z", 4),
        (str(ts(2026, 1, 5, 1)), 4),
        (str(ts(2026, 1, 5) * 1000 + 500), 4),
    ],
)
def test_midnight_times_name_a_date_for_daily_bars(value: str, day: int) -> None:
    out = parse(f"date,close\n{value},1\n", zone=NY)
    assert out.bars["ts"].tolist() == [ts(2026, 1, day, tz=NY)]


def test_midnight_times_stay_instants_for_intraday_bars() -> None:
    out = parse(f"date,close\n{ts(2026, 1, 5)},1\n", intraday=True, zone=NY)
    assert out.bars["ts"].tolist() == [ts(2026, 1, 5)]


def test_the_repeated_hour_of_a_clock_change_keeps_both_passes() -> None:
    # New York sets its clocks back at 02:00 on 2026-11-01: 01:00-02:00 happens twice.
    walls = ["00:30", "01:00", "01:30", "01:00", "01:30", "02:00"]
    text = "ts,close\n" + "".join(f"2026-11-01 {w},{i}\n" for i, w in enumerate(walls))
    out = parse(text, intraday=True, zone=NY)
    assert out.duplicates == 0 and out.bars["close"].tolist() == [0, 1, 2, 3, 4, 5]
    first = ts(2026, 11, 1, 4, 30)
    assert out.bars["ts"].tolist() == [first + 1800 * i for i in range(6)]


def test_other_repeated_times_stay_duplicates() -> None:
    # An ordinary time, a skipped one (2026-03-08 02:30) and times with an offset.
    for value in ("2026-11-02 01:30", "2026-03-08 02:30", "2026-11-01 01:30-04:00"):
        out = parse(f"ts,close\n{value},1\n{value},2\n", intraday=True, zone=NY)
        assert (out.duplicates, out.bars["close"].tolist()) == (1, [2]), value
    # Daily bars only name the date.
    out = parse("ts,close\n2026-11-01 01:30,1\n2026-11-01 01:30,2\n", zone=NY)
    assert out.bars["ts"].tolist() == [ts(2026, 11, 1, tz=NY)]
    # A rejected first pass still counts as the first.
    out = parse("ts,close\n2026-11-01 01:30,x\n2026-11-01 01:30,2\n", intraday=True, zone=NY)
    assert out.bars["ts"].tolist() == [ts(2026, 11, 1, 6, 30)]


@pytest.mark.parametrize(
    "value", ["2026-01-05", "2026-01-05Z", "20260105", "05/01/2026", "2026.01.05"]
)
def test_intraday_bars_need_a_time_of_day(value: str) -> None:
    text = f"date,close\n{value},1\n{ts(2026, 1, 6)},2\n{ts(2026, 1, 7) * 1000},3\n"
    out = parse(text, intraday=True, date_order="dmy")
    assert [(e.line, e.message) for e in out.errors] == [(2, "time of day is missing")]
    # Unix times are instants, midnight included.
    assert out.bars["ts"].tolist() == [ts(2026, 1, 6), ts(2026, 1, 7)]
    assert parse(text, date_order="dmy").rejected == 0


def test_parsing_does_not_hold_the_rows_of_the_file() -> None:
    rows = 40_000
    start = datetime(2026, 1, 5)
    data = "\n".join(
        ["ts,open,high,low,close,volume"]
        + [
            f"{start + timedelta(minutes=i):%Y-%m-%d %H:%M},100.25,101.25,99.25,100.75,1000"
            for i in range(rows)
        ]
    ).encode()
    tracemalloc.start()
    try:
        out = parse_csv(data, intraday=True, zone=UTC)
        peak = tracemalloc.get_traced_memory()[1]
    finally:
        tracemalloc.stop()
    assert len(out.bars) == rows
    # Rows kept as lists of strings took over 1 kB each.
    assert peak < rows * 250, f"{peak / rows:.0f} bytes per row"


def test_writing_holds_one_batch_of_records(tmp_path: Path) -> None:
    rows = 40_000
    frame = pd.DataFrame([(60 * i, 1.5, 2.5, 0.5, 1.5, 1.5, 10.5) for i in range(rows)])
    frame.columns = BAR_COLUMNS
    engine = create_engine(f"sqlite:///{tmp_path}/w.db")
    Base.metadata.create_all(engine)
    with Session(engine) as s, s.begin():
        s.add(
            LocalSymbol(
                symbol=SYMBOL,
                name="A",
                type="equity",
                currency="USD",
                timezone="UTC",
                created_at=datetime.now(UTC),
                updated_at=datetime.now(UTC),
            )
        )
        s.flush()
        tracemalloc.start()
        try:
            local_service._upsert(s, SYMBOL, "1m", frame)
            peak = tracemalloc.get_traced_memory()[1]
        finally:
            tracemalloc.stop()
    engine.dispose()
    # A record per bar, all at once, took over 600 bytes each.
    assert peak < rows * 300, f"{peak / rows:.0f} bytes per row"


# ------------------------------------------------------------------ resampling


def _frame(times: list[int]) -> pd.DataFrame:
    return pd.DataFrame([(t, 1, 2, 0, 1, 1, 1) for t in times], columns=BAR_COLUMNS)


def test_day_and_week_rules_use_local_dates() -> None:
    # 2026-01-05 is a Monday; 03:00Z is still Sunday in New York.
    times = [ts(2026, 1, 5, 3), ts(2026, 1, 5, 15), ts(2026, 1, 9, 15), ts(2026, 1, 12, 15)]
    daily = resample_bars(_frame(times), "day", 1, "America/New_York")
    assert daily["ts"].tolist() == [ts(2026, 1, d, tz=NY) for d in (4, 5, 9, 12)]
    weekly = resample_bars(_frame(times), "week", 1, "America/New_York")
    assert weekly["ts"].tolist() == [
        ts(*d, tz=NY) for d in ((2025, 12, 29), (2026, 1, 5), (2026, 1, 12))
    ]
    assert weekly["volume"].tolist() == [1, 2, 1]
    with pytest.raises(ValueError, match="factor 1"):
        resample_bars(_frame(times), "week", 2, "UTC")


# ------------------------------------------------------------------ import routes


def test_dry_run_previews_without_writing(api: TestClient) -> None:
    text = "Date,Close\n2026-01-05,1\n2026-01-05,2\nbad,3\n2026-01-06,4\n"
    out = load(api, text, dryRun="true")
    assert out == {
        "symbol": SYMBOL,
        "interval": "1d",
        "dryRun": True,
        "headers": ["Date", "Close"],
        "columns": {"time": "Date", "close": "Close"},
        "rows": 4,
        "bars": 2,
        "duplicates": 1,
        "rejected": 1,
        "errors": [{"line": 4, "message": "time is not recognised"}],
        "from": ts(2026, 1, 5),
        "to": ts(2026, 1, 6),
        "sample": [
            {"t": ts(2026, 1, 5), "o": 2, "h": 2, "l": 2, "c": 2, "v": 0},
            {"t": ts(2026, 1, 6), "o": 4, "h": 4, "l": 4, "c": 4, "v": 0},
        ],
    }
    assert api.get("/api/local/symbols").json() == []
    assert api.get("/api/bars", params={"symbol": SYMBOL}).status_code == 404


def test_import_lists_the_symbol_and_its_series(api: TestClient) -> None:
    before = int(time.time())
    out = load(api, daily_csv(8), symbol="local:acme", name=" Acme ", type="crypto", currency="eur")
    assert out["symbol"] == SYMBOL and out["dryRun"] is False and len(out["sample"]) == 5
    load(api, minute_csv(1, 10), interval="1h", timezone="UTC")
    res = api.get("/api/local/symbols")
    assert res.headers["cache-control"] == "private, no-cache"
    (row,) = res.json()
    assert row.pop("updatedAt") >= before
    assert row == {
        "symbol": SYMBOL,
        "name": "Acme",
        "type": "crypto",
        "currency": "EUR",
        "timezone": "UTC",
        "series": [
            {
                "interval": "60m",
                "bars": 10,
                "from": ts(2026, 1, 5, 9, 30),
                "to": ts(2026, 1, 5, 9, 39),
            },
            {"interval": "1d", "bars": 8, "from": ts(2026, 1, 5), "to": ts(2026, 1, 14)},
        ],
    }


def test_a_new_symbol_gets_the_defaults_and_keeps_its_metadata(api: TestClient) -> None:
    load(api, daily_csv(2))
    (row,) = api.get("/api/local/symbols").json()
    assert (row["name"], row["type"], row["currency"], row["timezone"]) == (
        "ACME",
        "equity",
        "USD",
        "UTC",
    )
    load(api, daily_csv(2), name="Acme", currency="GBp", timezone="America/New_York")
    load(api, daily_csv(3))
    (row,) = api.get("/api/local/symbols").json()
    assert (row["name"], row["currency"], row["timezone"]) == ("Acme", "GBp", "America/New_York")
    assert row["series"][0]["from"] == ts(2026, 1, 5, tz=NY)


def test_replace_swaps_and_merge_upserts(api: TestClient) -> None:
    load(api, "date,close\n2026-01-05,1\n2026-01-06,2\n")
    load(api, "date,close\n2026-01-06,20\n2026-01-07,30\n", mode="merge")
    assert bars(api)["c"] == [1, 20, 30]
    load(api, "date,close\n2026-01-08,4\n")
    assert bars(api)["c"] == [4]


def refused_zone(res: Response) -> None:
    assert res.status_code == 422, res.text
    assert res.json()["headers"] == []
    assert "UTC" in res.json()["detail"] and "delete the symbol" in res.json()["detail"]


def test_stored_series_are_never_relabelled_with_another_timezone(api: TestClient) -> None:
    daily = "date,close\n2026-01-05,1\n"
    minute = "ts,close\n2026-01-05 10:00,1\n"
    load(api, daily)
    load(api, minute, interval="1m")
    before = api.get("/api/local/symbols").json()
    for dry in ("true", "false"):
        # Another interval would survive; so would the same one when merging.
        refused_zone(post(api, daily, timezone="Europe/Berlin", dryRun=dry))
        refused_zone(post(api, daily, interval="5m", timezone="Europe/Berlin", dryRun=dry))
        refused_zone(post(api, daily, timezone="Europe/Berlin", mode="merge", dryRun=dry))
    assert api.get("/api/local/symbols").json() == before
    load(api, daily, timezone="UTC", mode="merge")
    load(api, daily)
    # Alone, a series may be replaced in another zone, but not merged into.
    api.delete(f"/api/local/symbols/{SYMBOL}", params={"interval": "1m"})
    refused_zone(post(api, daily, timezone="Europe/Berlin", mode="merge"))
    load(api, daily, timezone="Europe/Berlin")
    assert bars(api)["t"] == [ts(2026, 1, 5, tz=ZoneInfo("Europe/Berlin"))]
    # A symbol without bars has nothing to relabel.
    api.delete(f"/api/local/symbols/{SYMBOL}", params={"interval": "1d"})
    load(api, daily, timezone="America/New_York", mode="merge")
    assert api.get("/api/local/symbols").json()[0]["timezone"] == "America/New_York"


def test_a_timezone_changed_while_a_file_is_read_is_not_overwritten(
    api: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    daily = "date,close\n2026-01-05,1\n"

    def meanwhile(data: bytes, **kw: Any) -> ParsedCsv:
        monkeypatch.setattr(local_service, "parse_csv", parse_csv)
        load(api, daily, timezone="America/New_York", interval="1wk")
        return parse_csv(data, **kw)

    monkeypatch.setattr(local_service, "parse_csv", meanwhile)
    res = post(api, daily)  # read as UTC, the zone of a new symbol when it arrived
    assert res.status_code == 422 and "America/New_York" in res.json()["detail"]
    (row,) = api.get("/api/local/symbols").json()
    assert row["timezone"] == "America/New_York"
    assert [s["interval"] for s in row["series"]] == ["1wk"]


def test_delete_a_series_or_the_symbol(api: TestClient) -> None:
    load(api, daily_csv(3))
    load(api, minute_csv(1, 5), interval="1m")
    path = f"/api/local/symbols/{SYMBOL}"
    assert api.delete(path, params={"interval": "5m"}).status_code == 404
    assert api.delete(path, params={"interval": "7m"}).status_code == 422
    assert api.delete(path, params={"interval": "1m"}).status_code == 204
    (row,) = api.get("/api/local/symbols").json()
    assert [s["interval"] for s in row["series"]] == ["1d"]
    # The web app sends the colon percent-encoded.
    assert api.delete("/api/local/symbols/LOCAL%3AACME").status_code == 204
    assert api.get("/api/local/symbols").json() == []
    assert api.delete(path).status_code == 404
    # The bars went with the symbol.
    load(api, "date,close\n2026-03-02,1\n", mode="merge")
    assert bars(api)["c"] == [1]


def test_refused_imports(api: TestClient) -> None:
    res = post(api, "date,close\n01/02/2026,1\n")
    assert res.status_code == 422
    assert res.json()["headers"] == ["date", "close"]
    assert "ambiguous date order" in res.json()["detail"]
    res = post(api, "date,close\nx,1\n")
    assert res.status_code == 422 and "no usable rows" in res.json()["detail"]
    assert load(api, "date,close\nx,1\n", dryRun="true")["from"] is None
    assert post(api, daily_csv(1), timezone="Mars/Olympus").status_code == 422
    assert post(api, daily_csv(1), interval="7m").status_code == 422
    assert post(api, daily_csv(1), symbol="AAPL").status_code == 422
    assert post(api, daily_csv(1), symbol="LOCAL:A..B").status_code == 422
    assert post(api, daily_csv(1), mode="append").status_code == 422
    for content_type in ("text/plain", "application/x-www-form-urlencoded"):
        res = post(api, daily_csv(1), headers={"Content-Type": content_type})
        assert res.status_code == 415, content_type
    assert api.get("/api/local/symbols").json() == []


def test_column_parameters(api: TestClient) -> None:
    out = load(
        api,
        "When,O1,H1,L1,C1,A1,V1\n2026-01-05,1,3,0,2,1.5,9\n",
        timeColumn="When",
        openColumn="O1",
        highColumn="H1",
        lowColumn="L1",
        closeColumn="C1",
        adjCloseColumn="A1",
        volumeColumn="V1",
    )
    assert out["columns"] == {
        "time": "When",
        "open": "O1",
        "high": "H1",
        "low": "L1",
        "close": "C1",
        "adjClose": "A1",
        "volume": "V1",
    }
    assert bars(api, adjusted="true")["c"] == [1.5]
    assert bars(api, adjusted="true")["h"] == [2.25]
    assert bars(api)["h"] == [3]


def test_clock_column_parameter(api: TestClient) -> None:
    text = "Day,Hour,Close\n2026-01-05,09:30,1\n2026-01-05,09:31,2\n"
    out = load(api, text, interval="1m", timeColumn="Day", clockColumn="hour")
    assert out["columns"] == {"time": "Day", "clock": "Hour", "close": "Close"}
    assert bars(api, interval="1m")["t"] == [ts(2026, 1, 5, 9, 30), ts(2026, 1, 5, 9, 31)]
    res = post(api, text, interval="1m", timeColumn="Day", clockColumn="Nope")
    assert res.status_code == 422 and "clockColumn" in res.json()["detail"]


def test_upload_size_cap(api: TestClient, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(local_routes, "MAX_UPLOAD_BYTES", 100)
    assert post(api, daily_csv(10)).status_code == 413

    def chunks() -> Iterator[bytes]:
        for _ in range(20):
            yield b"2026-01-05,1\n"

    res = api.post(URL, params={"interval": "1d"}, content=chunks(), headers=CSV)
    assert res.status_code == 413
    assert load(api, "date,close\n2026-01-05,1\n")["bars"] == 1


def test_instance_row_limit(make_app: Callable[..., TestClient]) -> None:
    api = make_app(local_bars_max_rows=5)
    load(api, daily_csv(4))
    for dry in ("true", "false"):
        res = post(api, daily_csv(2), symbol="LOCAL:B", dryRun=dry)
        assert res.status_code == 413
        assert "LOCAL_BARS_MAX_ROWS" in res.json()["detail"]
    assert [r["symbol"] for r in api.get("/api/local/symbols").json()] == [SYMBOL]
    # Replacing counts the replaced series out; merging counts overlapping times once.
    load(api, daily_csv(5))
    load(api, daily_csv(5), mode="merge")
    assert post(api, daily_csv(6), mode="merge").status_code == 413


def test_merging_counts_overlapping_bars_across_batches(
    make_app: Callable[..., TestClient], monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(local_service, "_WRITE_BATCH", 3)
    api = make_app(local_bars_max_rows=15)
    load(api, daily_csv(10))
    # Five stored bars between the new ones' ends are not in the file.
    gappy = daily_csv(15).split("\n")
    del gappy[3:8]
    assert load(api, "\n".join(gappy), mode="merge")["bars"] == 10
    assert len(bars(api)["t"]) == 15
    assert post(api, daily_csv(16), mode="merge").status_code == 413


# ------------------------------------------------------------------ reading


def test_stored_series_pages_and_is_never_cached(api: TestClient) -> None:
    load(api, daily_csv(10))
    page = bars(api, limit=4)
    assert page["c"] == [106, 107, 108, 109] and page["hasMore"] is True
    older = bars(api, limit=100, to=page["t"][0])
    assert older["c"] == list(range(100, 106)) and older["hasMore"] is False
    res = api.get("/api/bars", params={"symbol": SYMBOL, "to": ts(2026, 1, 9), "prepost": "true"})
    assert res.headers["cache-control"] == "private, no-cache"
    assert res.json()["prepost"] is False
    assert bars(api, interval="1m")["t"] == []
    res = api.get("/api/bars", params={"symbol": "LOCAL:NOPE"})
    assert res.status_code == 404


def test_intraday_is_derived_from_the_coarsest_divisor(api: TestClient) -> None:
    load(api, minute_csv(2, 120), interval="1m")
    five = bars(api, interval="5m")
    assert len(five["t"]) == 48
    assert five["t"][:2] == [ts(2026, 1, 5, 9, 30), ts(2026, 1, 5, 9, 35)]
    assert (five["o"][0], five["h"][0], five["l"][0], five["c"][0], five["v"][0]) == (
        0,
        6,
        -1,
        5,
        50,
    )
    # A coarser divisor wins over 1m; buckets start at each day's first bar.
    load(api, minute_csv(2, 4, step=30), interval="30m")
    hourly = bars(api, interval="1h")
    assert hourly["t"] == [ts(2026, 1, d, h, 30) for d in (5, 6) for h in (9, 10)]
    assert hourly["v"] == [20] * 4
    assert bars(api, interval="90m")["t"][:2] == [ts(2026, 1, 5, 9, 30), ts(2026, 1, 5, 11)]
    # 30m does not divide 2m: that comes from 1m.
    assert len(bars(api, interval="2m")["t"]) == 120


def test_nothing_finer_gives_an_empty_page(api: TestClient) -> None:
    load(api, daily_csv(3))
    for interval in ("1m", "5m", "60m"):
        out = bars(api, interval=interval)
        assert (out["t"], out["hasMore"]) == ([], False)


def test_longer_intervals_come_from_daily(api: TestClient) -> None:
    load(api, daily_csv(90), timezone="America/New_York")
    weekly = bars(api, interval="1wk")
    assert weekly["t"][:2] == [ts(2026, 1, 5, tz=NY), ts(2026, 1, 12, tz=NY)]
    assert (weekly["o"][0], weekly["h"][0], weekly["c"][0]) == (99, 106, 104)
    assert bars(api, interval="5d") == {**weekly, "interval": "5d"}
    assert bars(api, interval="1mo")["t"][:2] == [ts(2026, 1, 1, tz=NY), ts(2026, 2, 1, tz=NY)]
    assert bars(api, interval="3mo")["t"] == [ts(2026, 1, 1, tz=NY), ts(2026, 4, 1, tz=NY)]


def test_daily_and_longer_from_intraday(api: TestClient) -> None:
    load(api, minute_csv(8, 3, step=60), interval="60m")
    daily = bars(api, interval="1d")
    assert daily["t"] == [ts(2026, 1, d) for d in range(5, 13)]
    assert (daily["o"][0], daily["c"][0], daily["v"][0]) == (0, 3, 30)
    assert bars(api, interval="1wk")["t"] == [ts(2026, 1, 5), ts(2026, 1, 12)]
    # A stored daily series is preferred over deriving one.
    load(api, "date,close\n2026-02-02,7\n")
    assert bars(api, interval="1d")["c"] == [7]
    assert bars(api, interval="1wk")["c"] == [7]


@pytest.mark.parametrize(
    ("stored", "target"),
    [("1m", "5m"), ("1m", "90m"), ("1m", "1d"), ("1m", "1wk"), ("1d", "1wk"), ("1d", "1mo")],
)
def test_pages_read_in_chunks_match_the_whole_series(
    api: TestClient, monkeypatch: pytest.MonkeyPatch, stored: str, target: str
) -> None:
    text = daily_csv(130) if stored == "1d" else minute_csv(16, 100)
    load(api, text, interval=stored)
    whole = bars(api, interval=target, limit=20_000)
    assert len(whole["t"]) > 2 and whole["hasMore"] is False
    monkeypatch.setattr(local_service, "_FIRST_CHUNK", 3)
    monkeypatch.setattr(local_service, "_MAX_CHUNK", 3)
    for size in (1, 2, 7):
        seen: list[tuple[int, float, float, float]] = []
        end: int | None = None
        while True:
            params: dict[str, Any] = {"interval": target, "limit": size}
            if end is not None:
                params["to"] = end
            page = bars(api, **params)
            seen[:0] = zip(page["t"], page["o"], page["c"], page["v"], strict=True)
            if not page["hasMore"]:
                break
            end = page["t"][0]
        assert seen == list(zip(whole["t"], whole["o"], whole["c"], whole["v"], strict=True))
    lo, hi = whole["t"][1], whole["t"][-1]
    window = bars(api, **{"interval": target, "from": lo, "to": hi, "limit": 20_000})
    assert window["t"] == whole["t"][1:-1] and window["c"] == whole["c"][1:-1]


def sparse_minute_csv(days: int) -> str:
    """Bars every 47 minutes around the clock from 2026-02-20, over the New York clock
    change of 2026-03-08 and several month and quarter ends."""
    first = datetime(2026, 2, 20, tzinfo=UTC)
    lines = ["ts,open,high,low,close,volume"]
    for i in range(days * 24 * 60 // 47):
        at = int((first + timedelta(minutes=47 * i)).timestamp())
        lines.append(f"{at},{i % 91},{i % 91 + 2},{i % 7 - 1},{i % 53},{i % 11}")
    return "\n".join(lines)


@pytest.mark.parametrize("target", ["90m", "1d", "1wk", "1mo", "3mo"])
def test_chunked_derivation_equals_resampling_at_once(
    api: TestClient, monkeypatch: pytest.MonkeyPatch, target: str
) -> None:
    load(api, sparse_minute_csv(50), interval="1m", timezone="America/New_York")
    store = local_service.LocalStore(api.app.state.engine)  # type: ignore[attr-defined]
    spec = INTERVALS[target]
    source, _ = store.bars(SYMBOL, INTERVALS["1m"], limit=100_000)
    plan = local_service._plan(spec, lambda name: name == "1m")
    assert plan is not None
    whole = source
    for rule, factor in plan[1]:
        whole = resample_bars(whole, rule, factor, "America/New_York")
    times = whole["ts"].tolist()
    windows = [(None, None), (times[len(times) // 3], times[-1]), (None, times[len(times) // 2])]
    for chunk in (7, 64, 100_000):
        monkeypatch.setattr(local_service, "_FIRST_CHUNK", chunk)
        monkeypatch.setattr(local_service, "_MAX_CHUNK", chunk)
        for start, end in windows:
            for limit in (1, 5, 10_000):
                inside = whole[
                    (whole["ts"] >= (start or 0)) & (whole["ts"] < (end or local_csv.MAX_TS))
                ]
                page, more = store.bars(SYMBOL, spec, start=start, end=end, limit=limit)
                assert more == (len(inside) > limit), (chunk, start, end, limit)
                pd.testing.assert_frame_equal(
                    page, inside.tail(limit).reset_index(drop=True), check_dtype=False
                )


@pytest.mark.parametrize(("target", "limit"), [("5m", 300), ("1wk", 2), ("3mo", 2)])
def test_deriving_holds_a_chunk_not_the_series(
    api: TestClient, monkeypatch: pytest.MonkeyPatch, target: str, limit: int
) -> None:
    load(api, minute_csv(20, 100), interval="1m")
    monkeypatch.setattr(local_service, "_FIRST_CHUNK", 50)
    monkeypatch.setattr(local_service, "_MAX_CHUNK", 200, raising=False)
    sizes: list[int] = []

    def counting(df: pd.DataFrame, *args: Any) -> pd.DataFrame:
        sizes.append(len(df))
        return resample_bars(df, *args)

    monkeypatch.setattr(local_service, "resample_bars", counting)
    page = bars(api, interval=target, limit=limit)
    assert page["t"]
    # A chunk and at most the day of 100 bars held back from the one before.
    assert sizes and max(sizes) <= 300, max(sizes)


# ------------------------------------------------------------------ the rest of the app


def test_symbol_info(api: TestClient) -> None:
    load(api, "date,close\n2026-01-05,1.2345\n2026-01-06,1.5\n", type="forex", name="Pair")
    res = api.get(f"/api/symbols/{SYMBOL.lower()}")
    assert res.headers["cache-control"] == "private, no-cache"
    assert res.json() == {
        "symbol": SYMBOL,
        "name": "Pair",
        "exchange": "LOCAL",
        "exchangeName": "Imported data",
        "type": "currency",
        "currency": "USD",
        "timezone": "UTC",
        "session": None,
        "priceHint": 4,
        "minTick": 0.0001,
        "hasIntraday": False,
    }
    load(api, "date,close\n2026-01-05 10:00,150\n", interval="1m")
    info = api.get(f"/api/symbols/{SYMBOL}").json()
    assert (info["priceHint"], info["minTick"], info["hasIntraday"]) == (2, 0.01, True)
    assert api.get("/api/symbols/LOCAL:NOPE").status_code == 404


def test_search_lists_imported_symbols(api: TestClient, provider: StrictProvider) -> None:
    # Not even before the first import: the browser would keep showing it as absent.
    res = api.get("/api/symbols/search", params={"q": "AAPL"})
    assert res.headers["cache-control"] == "private, no-cache"
    load(api, daily_csv(2), name="Apple orchard")
    load(api, daily_csv(2), symbol="LOCAL:PINEAPPLE", type="index")
    res = api.get("/api/symbols/search", params={"q": "apple"})
    assert res.headers["cache-control"] == "private, no-cache"
    found = [r["symbol"] for r in res.json()]
    # Prefix matches first, then the provider's, then the others.
    assert found[0] == SYMBOL and found[-1] == "LOCAL:PINEAPPLE" and len(found) > 2

    provider.calls.clear()
    for query in ("local:", "LOCAL:PINE", " Local:apple "):
        rows = api.get("/api/symbols/search", params={"q": query}).json()
        assert rows and all(r["exchange"] == "LOCAL" for r in rows), query
    assert api.get("/api/symbols/search", params={"q": "local:pine"}).json() == [
        {
            "symbol": "LOCAL:PINEAPPLE",
            "name": "PINEAPPLE",
            "exchange": "LOCAL",
            "type": "index",
            "typeDisplay": "Index",
        }
    ]
    assert "search" not in provider.calls
    blank = api.get("/api/symbols/search", params={"q": " "}).json()
    assert not [r for r in blank if r["exchange"] == "LOCAL"]

    provider.down = True
    rows = api.get("/api/symbols/search", params={"q": "orchard"}).json()
    assert [r["symbol"] for r in rows] == [SYMBOL]
    assert api.get("/api/symbols/search", params={"q": "zzzz"}).status_code == 503


def test_quotes(api: TestClient, provider: StrictProvider) -> None:
    load(api, daily_csv(3))
    load(api, "date,close\n2026-01-05,4\n", symbol="LOCAL:ONE", currency="TRY")
    asked = f"{SYMBOL},AAPL,local:one,LOCAL:NOPE"
    rows = api.get("/api/quotes", params={"symbols": asked}).json()
    assert [r["symbol"] for r in rows] == [SYMBOL, "AAPL", "LOCAL:ONE"]
    assert rows[0] == {
        "symbol": SYMBOL,
        "last": 102,
        "prevClose": 101,
        "change": 1,
        "changePercent": 1 / 101 * 100,
        "volume": 1002,
        "currency": "USD",
        "marketState": "CLOSED",
        "time": ts(2026, 1, 7),
    }
    assert (rows[2]["prevClose"], rows[2]["change"], rows[2]["currency"]) == (None, None, "TRY")
    provider.down = True
    rows = api.get("/api/quotes", params={"symbols": f"MSFT,{SYMBOL}"}).json()
    assert [r["symbol"] for r in rows] == [SYMBOL]
    assert api.get("/api/quotes", params={"symbols": "MSFT"}).status_code == 503
    provider.calls.clear()
    assert len(api.get("/api/quotes", params={"symbols": SYMBOL}).json()) == 1
    assert provider.calls == []


def test_market_service_without_a_store_omits_imported_symbols() -> None:
    provider = StrictProvider()
    market = MarketService(provider)
    assert [q["symbol"] for q in market.quotes([SYMBOL, "AAPL"])] == ["AAPL"]
    assert market.extended_quotes([SYMBOL]) == []
    with pytest.raises(ProviderUnsupported):
        market.fundamentals("local:acme")
    assert provider.leaks == []


def test_provider_features_are_unsupported(api: TestClient, provider: StrictProvider) -> None:
    load(api, daily_csv(3))
    for path in ("events", "options", "news", "fundamentals"):
        res = api.get(f"/api/{path}/{SYMBOL}")
        assert res.status_code == 501, path
        assert res.json()["code"] == "unsupported" and res.json()["feature"] == path
    provider.calls.clear()
    assert api.get("/api/quotes/extended", params={"symbols": SYMBOL}).json() == []
    assert api.get("/api/news", params={"symbols": SYMBOL}).json() == []
    assert provider.calls == []
    mixed = api.get("/api/quotes/extended", params={"symbols": f"{SYMBOL},AAPL"}).json()
    assert [r["symbol"] for r in mixed] == ["AAPL"]
    news = api.get("/api/news", params={"symbols": f"{SYMBOL},AAPL"}).json()
    assert news and {n["symbol"] for n in news} == {"AAPL"}


def test_sparklines_performance_and_peers(api: TestClient) -> None:
    load(api, daily_csv(30))
    res = api.get("/api/sparklines", params={"symbols": f"{SYMBOL},AAPL", "limit": 3})
    assert res.json()[SYMBOL]["closes"] == [127, 128, 129]
    assert res.headers["cache-control"] == "private, no-cache"
    perf = api.get(f"/api/performance/{SYMBOL}")
    assert perf.status_code == 200 and perf.json()["symbol"] == SYMBOL
    assert api.get(f"/api/peers/{SYMBOL}").json()["rows"] == []


def test_live_accepts_imported_symbols_without_polling(
    make_app: Callable[..., TestClient], provider: StrictProvider
) -> None:
    api = make_app(live_poll_after_s=0.01, live_poll_interval_s=0.01)
    load(api, daily_csv(3))
    with api.websocket_connect("/ws") as ws:
        ws.send_json({"op": "subscribe", "symbols": ["local:acme"]})
        while (frame := ws.receive_json())["type"] != "subscribed":
            pass
        assert frame["symbols"] == [SYMBOL]
        assert api.app.state.live_hub.symbol_count() == 0  # type: ignore[attr-defined]
        ws.send_json({"op": "subscribe", "symbols": ["AAPL"]})
        while ws.receive_json()["type"] != "tick":
            pass
        ws.send_json({"op": "unsubscribe", "symbols": [SYMBOL]})
        while (frame := ws.receive_json())["type"] != "subscribed":
            pass
        assert frame["symbols"] == ["AAPL"]
        ws.send_json({"op": "subscribe", "symbols": ["LOCAL:A B"]})
        while ws.receive_json()["type"] != "error":
            pass


def test_watchlists_and_screener_accept_but_never_track(api: TestClient) -> None:
    load(api, daily_csv(3))
    res = api.post(
        "/api/watchlists",
        json={
            "id": "wl-1",
            "name": "Mine",
            "items": [{"type": "symbol", "symbol": s} for s in ("local:acme", "AAPL")],
        },
    )
    assert res.status_code in (200, 201), res.text
    assert [i["symbol"] for i in res.json()["items"]] == [SYMBOL, "AAPL"]
    flags = api.patch("/api/flags", json={"local:acme": "red"})
    assert flags.status_code == 200, flags.text
    assert [f["symbol"] for f in flags.json()] == [SYMBOL]
    bad = {"id": "wl-2", "name": "Bad", "items": [{"type": "symbol", "symbol": "OTHER:X"}]}
    assert api.post("/api/watchlists", json=bad).status_code == 422
    state = api.app.state  # type: ignore[attr-defined]
    with state.sessionmaker(info={"all_owners": True}) as session:
        assert SYMBOL not in tracked_symbols(session, state.settings)
    snap = api.get("/api/screener/snapshot", params={"symbols": SYMBOL})
    assert snap.status_code == 200 and snap.json()["rows"] == {}
    scan = api.post(
        "/api/screener/scan", json={"universe": {"kind": "symbols", "symbols": [SYMBOL]}}
    )
    assert scan.status_code == 200, scan.text


def test_imported_data_survives_cache_clear_switch_and_prune(api: TestClient) -> None:
    load(api, daily_csv(5))
    assert api.post("/api/server/cache/clear").status_code == 200
    state = api.app.state  # type: ignore[attr-defined]
    ensure_cache_source(state.engine, "one")
    ensure_cache_source(state.engine, "two")
    state.bar_service.prune(
        datetime.now(UTC) + timedelta(days=400),
        max_rows=0,
        intraday_retention_days=0,
        daily_retention_days=0,
        protect_s=0,
    )
    assert len(bars(api)["t"]) == 5


# ------------------------------------------------------------------ users


def test_everyone_reads_only_admins_write(multi: Multi) -> None:
    path = f"/api/local/symbols/{SYMBOL}"
    assert post(multi.alice, daily_csv(3)).status_code == 403
    assert post(multi.alice, daily_csv(3), dryRun="true").status_code == 403
    load(multi.owner, daily_csv(3))
    assert [r["symbol"] for r in multi.alice.get("/api/local/symbols").json()] == [SYMBOL]
    assert len(bars(multi.bob)["t"]) == 3
    assert multi.alice.delete(path).status_code == 403
    service = multi.new_client()
    token = {"X-Alerts-Token": "svc-token-0123456789abcdef0123456789abcdef"}
    assert service.get("/api/bars", params={"symbol": SYMBOL}, headers=token).status_code == 200
    assert service.delete(path, headers=token).status_code in (401, 403)
    assert multi.new_client().get("/api/local/symbols").status_code == 401
    assert post(multi.new_client(), daily_csv(1)).status_code == 401
    assert multi.owner.delete(path).status_code == 204


# ------------------------------------------------------------------ migration


def test_migration_up_and_down(tmp_path: Path) -> None:
    url = f"sqlite:///{tmp_path}/m.db"
    cfg = alembic_config(url)
    engine = create_engine(url)
    command.upgrade(cfg, "head")
    assert {"local_symbols", "local_bars"} <= set(inspect(engine).get_table_names())
    command.downgrade(cfg, "f1c6a3b8d207")
    assert not {"local_symbols", "local_bars"} & set(inspect(engine).get_table_names())
    command.upgrade(cfg, "head")
    with engine.connect() as conn:
        sql = conn.exec_driver_sql("SELECT sql FROM sqlite_master WHERE name = 'local_bars'")
        assert "WITHOUT ROWID" in sql.scalar_one()
    engine.dispose()


def test_every_interval_has_a_derivation() -> None:
    assert {i for i, s in INTERVALS.items() if not s.intraday} == set(local_service._REACH)
