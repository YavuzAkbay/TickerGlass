"""Pure parsers of the source documents: bytes in, `MacroEvent`s out. No I/O. A document that
cannot be read yields nothing (or raises `ValueError`), which the job treats as a failure."""

import json
import re
from dataclasses import replace
from datetime import UTC, date, datetime, time
from html.parser import HTMLParser

from ..holidays import US_TZ
from .catalogue import MacroEvent, bea_event, census_event, event, fed_slug

#: Words that mark an entry which is no scheduled release.
_SKIPPED = re.compile(r"cancell?ed|unscheduled|notation", re.IGNORECASE)
_MAX_PERIOD = 80
FOMC_TIME = time(14, 0)
_FED_TIMES = {
    "fomc_minutes": time(14, 0),
    "beige_book": time(14, 0),
    "industrial_production": time(9, 15),
}
_CLOCK = re.compile(r"(\d{1,2}):(\d{2})\s*([ap])\.?m\.?", re.IGNORECASE)
_MONTHS = ("jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec")


def et_timestamp(day: date, at: time) -> int:
    """Unix seconds of a New York wall-clock time."""
    return int(datetime.combine(day, at, US_TZ).timestamp())


def _unique(events: list[MacroEvent]) -> list[MacroEvent]:
    """One event per (slug, time), soonest first (the table's primary key per source). Releases
    for several periods at once (a catch-up) list them all."""
    out: dict[tuple[str, int], MacroEvent] = {}
    periods: dict[tuple[str, int], dict[str, None]] = {}
    for e in events:
        key = (e.slug, e.t)
        out.setdefault(key, e)
        if e.period:
            periods.setdefault(key, {})[e.period] = None
    for key, found in periods.items():
        out[key] = replace(out[key], period=", ".join(found)[:_MAX_PERIOD])
    return sorted(out.values(), key=lambda e: (e.t, e.slug))


# -- BEA (iCalendar) --------------------------------------------------------


def _ical_text(value: str) -> str:
    return re.sub(r"\\(.)", lambda m: " " if m[1] in "nN" else m[1], value)


def _ical_time(params: str, value: str) -> int | None:
    """Unix seconds of a `DTSTART`; None for a date without a time."""
    try:
        if value.endswith("Z"):
            return int(datetime.strptime(value, "%Y%m%dT%H%M%SZ").replace(tzinfo=UTC).timestamp())
        if "America/New_York" in params:
            local = datetime.strptime(value, "%Y%m%dT%H%M%S")
            return int(local.replace(tzinfo=US_TZ).timestamp())
    except ValueError:
        return None
    return None


def parse_bea(body: bytes) -> list[MacroEvent]:
    text = body.decode("utf-8-sig", errors="replace")
    text = re.sub(r"\r?\n[ \t]", "", text)  # unfold
    out: list[MacroEvent] = []
    fields: dict[str, tuple[str, str]] | None = None
    for line in text.splitlines():
        if line == "BEGIN:VEVENT":
            fields = {}
        elif line == "END:VEVENT" and fields is not None:
            summary = fields.get("SUMMARY")
            start = fields.get("DTSTART")
            status = fields.get("STATUS", ("", ""))[1]
            if summary and start and status != "CANCELLED":
                t = _ical_time(*start)
                found = None if t is None else bea_event(_ical_text(summary[1]), t)
                if found is not None:
                    out.append(found)
            fields = None
        elif fields is not None:
            head, sep, value = line.partition(":")
            if sep:
                name, _, params = head.partition(";")
                fields[name] = (params, value)
    return _unique(out)


# -- Census (HTML table) ----------------------------------------------------


class _CensusTable(HTMLParser):
    """Rows of `<table id="calendar">` as `[(text, sort key)]` cells."""

    def __init__(self) -> None:
        super().__init__()
        self.rows: list[list[tuple[str, str]]] = []
        self._inside = False
        self._text: list[str] | None = None
        self._key = ""

    def _close_cell(self) -> None:
        if self._text is not None and self.rows:
            self.rows[-1].append((" ".join("".join(self._text).split()), self._key))
        self._text = None

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        values = dict(attrs)
        if tag == "table":
            self._inside = values.get("id") == "calendar"
        elif self._inside and tag == "tr":
            self._close_cell()
            self.rows.append([])
        elif self._inside and tag == "td":
            self._close_cell()  # the page has unclosed cells
            self._text = []
            self._key = values.get("sorttable_customkey") or ""

    def handle_endtag(self, tag: str) -> None:
        if tag in ("td", "tr"):
            self._close_cell()
        elif tag == "table":
            self._inside = False

    def handle_data(self, data: str) -> None:
        if self._text is not None:
            self._text.append(data)


def parse_census(body: bytes) -> list[MacroEvent]:
    table = _CensusTable()
    table.feed(body.decode("utf-8-sig", errors="replace"))
    table.close()
    out: list[MacroEvent] = []
    for cells in table.rows:
        if len(cells) < 4 or not re.fullmatch(r"\d{12}", cells[1][1]):
            continue
        try:
            local = datetime.strptime(cells[1][1], "%Y%m%d%H%M")
        except ValueError:
            continue
        period = cells[3][0][:_MAX_PERIOD] or None
        found = census_event(cells[0][0], et_timestamp(local.date(), local.time()), period)
        if found is not None:
            out.append(found)
    return _unique(out)


# -- Federal Reserve: FOMC meetings (HTML) -----------------------------------


class _FomcPage(HTMLParser):
    """`(year, month text, date text)` of every meeting row."""

    def __init__(self) -> None:
        super().__init__()
        self.meetings: list[tuple[int, str, str]] = []
        self._year: int | None = None
        self._month = ""
        self._field: str | None = None
        self._text: list[str] = []

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        if tag == "h4":
            self._field, self._text = "h4", []
        elif tag == "div":
            classes = (dict(attrs).get("class") or "").split()
            for name in ("month", "date"):
                if f"fomc-meeting__{name}" in classes:
                    self._field, self._text = name, []

    def handle_endtag(self, tag: str) -> None:
        if self._field is None or tag != ("h4" if self._field == "h4" else "div"):
            return
        text = " ".join("".join(self._text).split())
        if self._field == "h4":
            heading = re.fullmatch(r"(\d{4}) FOMC Meetings", text)
            self._year = int(heading[1]) if heading else None
        elif self._field == "month":
            self._month = text
        elif self._year is not None and self._month:
            self.meetings.append((self._year, self._month, text))
            self._month = ""
        self._field = None

    def handle_data(self, data: str) -> None:
        if self._field is not None:
            self._text.append(data)


def _decision_day(year: int, month_text: str, date_text: str) -> date | None:
    """The last day of a meeting: `Jan/Feb` + `31-1` is February 1."""
    if _SKIPPED.search(date_text):
        return None
    days = re.match(r"(\d{1,2})(?:\s*-\s*(\d{1,2}))?", date_text)
    months = [m.strip()[:3].lower() for m in month_text.split("/")]
    if days is None or not all(m in _MONTHS for m in months):
        return None
    first, last = _MONTHS.index(months[0]) + 1, _MONTHS.index(months[-1]) + 1
    try:
        return date(year + (last < first), last, int(days[2] or days[1]))
    except ValueError:
        return None


def parse_fomc(body: bytes) -> list[MacroEvent]:
    page = _FomcPage()
    page.feed(body.decode("utf-8-sig", errors="replace"))
    page.close()
    out: list[MacroEvent] = []
    for meeting in page.meetings:
        day = _decision_day(*meeting)
        if day is not None:
            out.append(event("fomc_decision", et_timestamp(day, FOMC_TIME)))
    return _unique(out)


# -- Federal Reserve: calendar.json -------------------------------------------


def _fed_time(text: str, fallback: time) -> time:
    found = _CLOCK.search(text)
    if found is None:
        return fallback
    hour = int(found[1]) % 12 + (12 if found[3].lower() == "p" else 0)
    minute = int(found[2])
    return time(hour, minute) if minute < 60 else fallback


def parse_fed(body: bytes) -> list[MacroEvent]:
    data = json.loads(body.decode("utf-8-sig"))
    entries = data.get("events") if isinstance(data, dict) else None
    if not isinstance(entries, list):
        raise ValueError("no events list")
    out: list[MacroEvent] = []
    for entry in entries:
        if not isinstance(entry, dict):
            continue
        title = str(entry.get("title") or "")
        slug = fed_slug(title)
        if slug is None or _SKIPPED.search(f"{title} {entry.get('description') or ''}"):
            continue
        month = re.fullmatch(r"(\d{4})-(\d{2})", str(entry.get("month") or "").strip())
        if month is None:
            continue
        at = _fed_time(str(entry.get("time") or ""), _FED_TIMES[slug])
        for part in str(entry.get("days") or "").split(","):
            try:
                day = date(int(month[1]), int(month[2]), int(part.strip()))
            except ValueError:
                continue
            out.append(event(slug, et_timestamp(day, at)))
    return _unique(out)
