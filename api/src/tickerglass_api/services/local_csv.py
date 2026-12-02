"""CSV parsing of imported OHLCV bars (docs/design/local-bars.md, "Parsing rules"). Pure:
no database. A file that cannot be imported at all raises `ImportRefused`; single bad rows
are counted and reported."""

import csv
import io
import math
import re
from array import array
from collections.abc import Callable, Iterable, Iterator, Mapping, Sequence
from dataclasses import dataclass
from datetime import UTC, datetime, time, timedelta, timezone, tzinfo
from itertools import islice
from typing import Literal

import numpy as np
import pandas as pd

from ..intervals import DAY
from ..providers.base import BAR_COLUMNS

DateOrder = Literal["auto", "ymd", "dmy", "mdy"]
DecimalMark = Literal["auto", "dot", "comma"]
_Mark = Literal["dot", "comma"]
_MARK_NAMES: dict[_Mark, str] = {"dot": "point", "comma": "comma"}

#: Data rows of one file.
MAX_FILE_ROWS = 500_000
#: Row problems reported back (every rejected row is counted).
MAX_ERRORS = 20
#: Accepted bar times: 1900-01-01 to 2100-01-01 UTC (the range `/api/bars` takes).
MIN_TS = -2_208_988_800
MAX_TS = 4_102_444_800
#: Unix times at least this large are milliseconds (as seconds: the year 5138).
_MILLIS_FROM = 1e11

#: Header names recognised for each column, in order of preference (matched in lower case).
_ALIASES: dict[str, tuple[str, ...]] = {
    "time": ("date", "time", "datetime", "timestamp", "ts"),
    "open": ("open", "o"),
    "high": ("high", "h"),
    "low": ("low", "l"),
    "close": ("close", "c", "last", "price", "value"),
    "adjClose": ("adj close", "adj_close", "adjclose"),
    "volume": ("volume", "vol", "v"),
}
#: Headers that may hold the time of day beside a column of dates (column key `clock`).
_CLOCK_ALIASES = ("time", "timestamp")
_LABELS = {"adjClose": "adjusted close"}
_DELIMITERS = (",", ";", "\t")

_TIME = r"(?:(?:T|\s+)(\d{1,2}):(\d{2})(?::(\d{2})(?:[.,](\d+))?)?)?"
_OFFSET = r"(?:\s*(Z|[+-]\d{2}(?::?\d{2})?))?"
_ISO = re.compile(r"(\d{4})-(\d{1,2})-(\d{1,2})" + _TIME + _OFFSET)
_COMPACT = re.compile(r"(\d{4})(\d{2})(\d{2})" + _TIME)
#: Three date parts around one separator: year-first, day-first or month-first.
_PARTS = re.compile(r"(\d{1,4})([./-])(\d{1,2})\2(\d{1,4})" + _TIME)
#: A date without a time of day, and a time of day on its own (`HH:MM[:SS]` or `HHMM[SS]`).
_DATE_ONLY = re.compile(r"\d{4}-\d{1,2}-\d{1,2}|\d{8}|\d{1,4}([./-])\d{1,2}\1\d{1,4}")
_CLOCK = re.compile(r"\d{1,2}:\d{2}(?::\d{2}(?:[.,]\d+)?)?" + _OFFSET)
_COMPACT_CLOCK = re.compile(r"([01]\d|2[0-3])([0-5]\d)([0-5]\d)?")
# Shorter positive numbers are not taken for unix times (a year or a row number).
_UNIX = re.compile(r"-\d+(?:\.\d*)?|\d{9,}(?:\.\d*)?")

_PLAIN = re.compile(r"[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?")
_GROUPED_COMMA = re.compile(r"[+-]?[1-9]\d{0,2}(?:,\d{3})+(?:\.\d*)?")
_GROUPED_DOT = re.compile(r"[+-]?[1-9]\d{0,2}(?:\.\d{3})+(?:,\d*)?")
_NON_FINITE = re.compile(r"[+-]?(?:nan|inf|infinity)", re.IGNORECASE)


class ImportRefused(Exception):
    """A file that is not imported: `headers` are its column names (for a column picker),
    `status` the HTTP answer."""

    def __init__(self, detail: str, headers: Sequence[str] = (), *, status: int = 422) -> None:
        super().__init__(detail)
        self.detail = detail
        self.headers = list(headers)
        self.status = status


class _BadRow(ValueError):
    """Why one row is rejected."""


@dataclass(frozen=True)
class RowError:
    line: int
    message: str


@dataclass(frozen=True)
class ParsedCsv:
    headers: list[str]
    #: Column key (a key of `_ALIASES`, or `clock`) -> header name used for it.
    columns: dict[str, str]
    #: Data rows of the file (blank lines not counted).
    rows: int
    #: BAR_COLUMNS, ascending, unique ts.
    bars: pd.DataFrame
    duplicates: int
    rejected: int
    #: The first `MAX_ERRORS` rejected rows.
    errors: list[RowError]


def parse_csv(
    data: bytes,
    *,
    intraday: bool,
    zone: tzinfo,
    date_order: DateOrder = "auto",
    decimal: DecimalMark = "auto",
    columns: Mapping[str, str] | None = None,
) -> ParsedCsv:
    """Bars of a CSV file. Times without an offset are read in `zone`; bars that are not
    `intraday` are stamped at the midnight of their date in `zone`. `columns` names the
    header of any column key; the others are detected. Dates in the `time` column are
    joined with the times of day of a `clock` column.

    The file is read several times (columns, date order, decimal mark, bars) instead of
    being held as rows: beside `data`, only the parsed bars are kept."""
    table = _Table(data, _delimiter(data))
    headers, count = _scan(table)
    mapping = _map_columns(headers, table, columns or {})
    index = {key: headers.index(name) for key, name in mapping.items()}

    def cell(row: list[str], key: str) -> str:
        i = index.get(key)
        return row[i].strip() if i is not None and i < len(row) else ""

    def when(row: list[str]) -> str:
        """The row's time: the `time` cell, with the time of day of the `clock` cell."""
        value = cell(row, "time")
        if "clock" not in index or not value:
            return value
        clock = cell(row, "clock")
        if not clock:
            return value
        if match := _COMPACT_CLOCK.fullmatch(clock):
            clock = ":".join(part for part in match.groups() if part)
        return f"{value} {clock}"

    order = date_order
    if order == "auto":
        order = _detect_order((cell(row, "time") for _, row in table.rows()), headers)
    if decimal == "auto":
        numeric = [i for key, i in index.items() if key not in ("time", "clock")]
        default: _Mark = "comma" if table.delimiter == ";" else "dot"
        mark = _detect_decimal(table, numeric, headers) or default
    else:
        mark = decimal

    def number(row: list[str], key: str, default: float | None = None) -> float:
        raw = cell(row, key)
        label = _LABELS.get(key, key)
        if not raw:
            if default is None:
                raise _BadRow(f"{label} is missing")
            return default
        value = _number(raw, mark)
        if value is None:
            raise _BadRow(f"{label} is not a number")
        if not math.isfinite(value):
            raise _BadRow(f"{label} is not finite")
        return value

    # Accepted rows in file order: a time each, and the other BAR_COLUMNS side by side.
    times = array("q")
    values = array("d")
    repeated: set[int] = set()
    errors: list[RowError] = []
    rejected = 0
    for line, row in table.rows():
        try:
            ts = _timestamp(when(row), order, intraday=intraday, zone=zone, repeated=repeated)
            close = number(row, "close")
            open_ = number(row, "open", close)
            high = number(row, "high", close)
            low = number(row, "low", close)
            adj_close = number(row, "adjClose", close)
            volume = number(row, "volume", 0.0)
            if volume < 0:
                raise _BadRow("volume is negative")
            if cell(row, "high") and cell(row, "low") and high < low:
                raise _BadRow("high is below low")
        except _BadRow as exc:
            rejected += 1
            if len(errors) < MAX_ERRORS:
                errors.append(RowError(line, str(exc)))
            continue
        times.append(ts)
        values.extend(
            (open_, max(high, open_, close), min(low, open_, close), close, adj_close, volume)
        )
    bars = _bars(times, values)
    return ParsedCsv(
        headers=headers,
        columns=mapping,
        rows=count,
        bars=bars,
        duplicates=len(times) - len(bars),
        rejected=rejected,
        errors=errors,
    )


def _bars(times: "array[int]", values: "array[float]") -> pd.DataFrame:
    """BAR_COLUMNS, ascending; the last row of a timestamp wins."""
    ts = np.frombuffer(times, dtype="int64")
    order = np.argsort(ts, kind="stable")
    ordered = ts[order]
    last = np.ones(len(ordered), dtype=bool)
    last[:-1] = ordered[1:] != ordered[:-1]
    keep = order[last]
    table = np.frombuffer(values, dtype="float64").reshape(-1, len(BAR_COLUMNS) - 1)
    frame = pd.DataFrame(table[keep], columns=BAR_COLUMNS[1:], copy=False)
    frame.insert(0, "ts", ts[keep])
    return frame


def _text(data: bytes) -> io.TextIOWrapper:
    """`data` as text, decoded while it is read (line endings untranslated)."""
    encoding = "utf-16" if data.startswith((b"\xff\xfe", b"\xfe\xff")) else "utf-8-sig"
    return io.TextIOWrapper(io.BytesIO(data), encoding=encoding, newline="")


def _not_text() -> ImportRefused:
    return ImportRefused("the file is not UTF-8 text")


def _delimiter(data: bytes) -> str:
    """The most frequent candidate outside quotes in the first non-blank line."""
    try:
        first = next((line for line in _text(data) if line.strip()), "")
    except UnicodeDecodeError:
        raise _not_text() from None
    unquoted = re.sub(r'"[^"]*"', "", first)
    return max(_DELIMITERS, key=unquoted.count)


@dataclass(frozen=True)
class _Table:
    """An uploaded file, parsed anew by each pass over it."""

    data: bytes
    delimiter: str

    def records(self) -> Iterator[tuple[int, list[str]]]:
        """The non-blank records with their line numbers, the header first."""
        reader = csv.reader(_text(self.data), delimiter=self.delimiter, skipinitialspace=True)
        try:
            for row in reader:
                if any(value.strip() for value in row):
                    yield reader.line_num, row
        except UnicodeDecodeError:
            raise _not_text() from None
        except csv.Error as exc:
            raise ImportRefused(f"not a readable CSV file: line {reader.line_num}: {exc}") from None

    def rows(self) -> Iterator[tuple[int, list[str]]]:
        """The data records."""
        return islice(self.records(), 1, None)


def _scan(table: _Table) -> tuple[list[str], int]:
    """Header names and the number of data rows, refusing a file that is empty, too long or
    not readable to its end."""
    records = table.records()
    first = next(records, None)
    if first is None:
        raise ImportRefused("the file is empty")
    headers = [value.strip() for value in first[1]]
    count = 0
    for _ in records:
        count += 1
        if count > MAX_FILE_ROWS:
            raise ImportRefused(f"the file has more than {MAX_FILE_ROWS} rows", headers, status=413)
    return headers, count


def _map_columns(headers: list[str], table: _Table, wanted: Mapping[str, str]) -> dict[str, str]:
    lowered: dict[str, str] = {}
    for name in headers:
        key = name.lower()
        lowered.setdefault(key, name)
        if key.startswith("<") and key.endswith(">"):  # MetaTrader: "<DATE>"
            lowered.setdefault(key[1:-1], name)

    def named(key: str) -> str | None:
        asked = wanted.get(key)
        if asked is None:
            return None
        found = asked if asked in headers else lowered.get(asked.strip().lower())
        if found is None:
            raise ImportRefused(f"{key}Column: the file has no column {asked!r}", headers)
        return found

    out: dict[str, str] = {}
    for key, aliases in _ALIASES.items():
        found = named(key) or next((lowered[a] for a in aliases if a in lowered), None)
        if found is not None:
            out[key] = found
    for key in ("time", "close"):
        if key not in out:
            raise ImportRefused(f"no {key} column found: name it with {key}Column", headers)
    clock = named("clock")
    if clock is None and _mostly(table, headers.index(out["time"]), _is_date_only):
        others = (lowered[a] for a in _CLOCK_ALIASES if a in lowered)
        clock = next(
            (
                name
                for name in others
                if name != out["time"] and _mostly(table, headers.index(name), _is_clock)
            ),
            None,
        )
    if clock is not None:
        out["clock"] = clock
    return out


def _is_date_only(value: str) -> bool:
    return _DATE_ONLY.fullmatch(value) is not None


def _is_clock(value: str) -> bool:
    return (_CLOCK.fullmatch(value) or _COMPACT_CLOCK.fullmatch(value)) is not None


def _mostly(table: _Table, column: int, test: Callable[[str], bool]) -> bool:
    """Whether more than half of the column's non-empty cells pass `test` (bad rows are
    rejected one by one later)."""
    total = passed = 0
    for _, row in table.rows():
        if column < len(row) and (value := row[column].strip()):
            total += 1
            passed += test(value)
    return passed * 2 > total


def _detect_order(values: Iterable[str], headers: list[str]) -> DateOrder:
    """The order of the file's `d/m/y` dates, decided by all of them. Year-first dates need
    no decision."""
    seen: set[DateOrder] = set()
    year_last = False
    for value in values:
        match = _PARTS.fullmatch(value)
        if match is None:
            continue
        first, _, second, third = match.group(1, 2, 3, 4)
        if len(first) == 4:
            continue
        if len(third) != 4:
            raise ImportRefused(
                f"ambiguous date order: {value!r} has no four-digit year; set dateOrder", headers
            )
        year_last = True
        a, b = int(first), int(second)
        if 12 < a <= 31 and 1 <= b <= 12:
            seen.add("dmy")
        elif 12 < b <= 31 and 1 <= a <= 12:
            seen.add("mdy")
    if len(seen) == 1:
        return seen.pop()
    if seen:
        raise ImportRefused(
            "ambiguous date order: the file has both day-first and month-first dates; "
            "set dateOrder",
            headers,
        )
    if year_last:
        raise ImportRefused(
            "ambiguous date order: no date tells day from month; set dateOrder to dmy or mdy",
            headers,
        )
    return "ymd"


def _year(digits: str) -> int:
    if len(digits) == 4:
        return int(digits)
    if len(digits) > 2:
        raise _BadRow("time is not recognised")
    return int(digits) + (2000 if int(digits) < 70 else 1900)


def _offset(text: str) -> tzinfo:
    if text == "Z":
        return UTC
    digits = text[1:].replace(":", "")
    delta = timedelta(hours=int(digits[:2]), minutes=int(digits[2:] or 0))
    return timezone(-delta if text[0] == "-" else delta)


def _moment(value: str, order: DateOrder, *, intraday: bool) -> datetime | float:
    """A time cell as a datetime (aware when it carries an offset) or unix seconds. For
    `intraday` bars a date needs its time of day."""
    if not value:
        raise _BadRow("time is missing")
    offset: str | None = None
    if match := _ISO.fullmatch(value):
        year, month, day, hour, minute, second, fraction, offset = match.groups()
        y = int(year)
    elif match := _COMPACT.fullmatch(value):
        year, month, day, hour, minute, second, fraction = match.groups()
        y = int(year)
    elif match := _PARTS.fullmatch(value):
        first, _, middle, third, hour, minute, second, fraction = match.groups()
        if len(first) == 4 or order == "ymd":
            year, month, day = first, middle, third
        elif order == "dmy":
            day, month, year = first, middle, third
        else:
            month, day, year = first, middle, third
        y = _year(year)
    elif _UNIX.fullmatch(value):
        number = float(value)
        return number / 1000 if abs(number) >= _MILLIS_FROM else number
    else:
        raise _BadRow("time is not recognised")
    if intraday and hour is None:
        raise _BadRow("time of day is missing")
    try:
        return datetime(
            y,
            int(month),
            int(day),
            int(hour or 0),
            int(minute or 0),
            int(second or 0),
            int((fraction or "")[:6].ljust(6, "0")),
            tzinfo=_offset(offset) if offset else None,
        )
    except ValueError:
        raise _BadRow("time is not a valid date") from None


def _timestamp(
    value: str, order: DateOrder, *, intraday: bool, zone: tzinfo, repeated: set[int]
) -> int:
    """The bar time of a time cell. `repeated` collects, over the rows of one file, the
    first instants of the wall times that `zone` has twice (clocks set back): such a time
    seen again names the second one."""
    moment = _moment(value, order, intraday=intraday)
    if isinstance(moment, datetime):
        if not 1899 <= moment.year <= 2100:
            raise _BadRow("time is out of range")
        aware = moment if moment.tzinfo else moment.replace(tzinfo=zone)
        seconds = aware.timestamp()
        if intraday and moment.tzinfo is None:
            # Later only for a wall time that occurs twice (a skipped one comes earlier).
            again = aware.replace(fold=1).timestamp()
            if again > seconds:
                first = math.floor(seconds)
                if first in repeated:
                    seconds = again
                else:
                    repeated.add(first)
    else:
        seconds = moment
    if not MIN_TS <= seconds <= MAX_TS:
        raise _BadRow("time is out of range")
    if intraday:
        return math.floor(seconds)
    # Without an offset, or exactly midnight in its own (unix times: UTC), the value names a
    # calendar date: converting it into `zone` could move it to a neighbouring day.
    if isinstance(moment, datetime):
        named = moment.tzinfo is None or moment.time() == time.min
        day = moment.date() if named else moment.astimezone(zone).date()
    else:
        day = datetime.fromtimestamp(seconds, UTC if seconds % DAY == 0 else zone).date()
    return int(datetime(day.year, day.month, day.day, tzinfo=zone).timestamp())


def _number(text: str, mark: _Mark) -> float | None:
    """`text` as a number with `mark` as the decimal mark, or None. The other one separates
    thousands, in well-formed groups only."""
    if _NON_FINITE.fullmatch(text):
        return float(text)
    group, grouped = (",", _GROUPED_COMMA) if mark == "dot" else (".", _GROUPED_DOT)
    if group in text:
        if grouped.fullmatch(text) is None:
            return None
        text = text.replace(group, "")
    if mark == "comma":
        text = text.replace(",", ".")
    return float(text) if _PLAIN.fullmatch(text) else None


def _detect_decimal(table: _Table, columns: list[int], headers: list[str]) -> _Mark | None:
    """The decimal mark of the file, from its numbers that only one mark can read ("1.5",
    "1,234.5", "1.234.567"); None when every number reads either way ("1,234", "12").
    A file with numbers of both kinds is refused."""
    found: _Mark | None = None
    where = ""
    for line, row in table.rows():
        for column in columns:
            value = row[column].strip() if column < len(row) else ""
            if "," not in value and "." not in value:
                continue
            if found is not None and _number(value, found) is not None:
                continue
            dot, comma = _number(value, "dot") is not None, _number(value, "comma") is not None
            if dot == comma:  # either mark reads it, or it is no number at all
                continue
            mark: _Mark = "dot" if dot else "comma"
            here = f"{value!r} (line {line}) needs a decimal {_MARK_NAMES[mark]}"
            if found is not None:
                raise ImportRefused(
                    f"ambiguous decimal mark: {where} but {here}; set decimal to dot or comma",
                    headers,
                )
            found, where = mark, here
    return found
