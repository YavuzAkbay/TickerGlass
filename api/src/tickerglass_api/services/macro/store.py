"""`macro_events` and the per-source state in AppMeta."""

from collections import Counter
from collections.abc import Sequence
from datetime import date, datetime, time, timedelta
from typing import Any

from sqlalchemy import Engine, delete, select
from sqlalchemy.orm import Session

from ...models import AppMeta, MacroEventRow
from ..holidays import US_TZ
from .catalogue import IMPACTS, Impact, MacroEvent

STATE_KEY = "macro_state"
#: Past rows are kept this long.
KEEP_PAST = timedelta(days=90)
#: A release type with this many stored dates further ahead than `VANISH_AHEAD` is not expected to
#: leave a source: if it does (a renamed title), its rows are kept.
VANISH_ROWS = 2
VANISH_AHEAD = timedelta(days=7)


class ShrunkError(ValueError):
    """A parse gave no upcoming event, or under half of what is stored: the old rows stay."""


def day_start(day: date) -> int:
    """Unix seconds of New York midnight starting `day`."""
    return int(datetime.combine(day, time(0), US_TZ).timestamp())


def replace_source(
    engine: Engine, source: str, events: Sequence[MacroEvent], now: datetime
) -> list[str]:
    """Replace one source's rows from today (New York) on, in one transaction.

    Returns the slugs that vanished from the parse (`VANISH_ROWS`); their stored rows stay, the
    rest is stored. This ends by itself once fewer than that many of their dates lie further than
    `VANISH_AHEAD` ahead. `ShrunkError` leaves every row as it is."""
    start = day_start(now.astimezone(US_TZ).date())
    ahead = int((now + VANISH_AHEAD).timestamp())
    upcoming = [e for e in events if e.t >= start]
    mine = (MacroEventRow.source == source, MacroEventRow.t >= start)
    with Session(engine) as session, session.begin():
        if not upcoming:
            raise ShrunkError("no upcoming events in the source")
        stored = session.execute(select(MacroEventRow.slug, MacroEventRow.t).where(*mine)).all()
        far = Counter(slug for slug, t in stored if t > ahead)
        parsed = {e.slug for e in upcoming}
        vanished = sorted(s for s, n in far.items() if n >= VANISH_ROWS and s not in parsed)
        expected = sum(1 for slug, _ in stored if slug not in vanished)
        if len(upcoming) * 2 < expected:
            raise ShrunkError(f"only {len(upcoming)} upcoming events, {expected} stored")
        session.execute(delete(MacroEventRow).where(*mine, MacroEventRow.slug.not_in(vanished)))
        session.add_all(
            MacroEventRow(
                source=source,
                slug=e.slug,
                t=e.t,
                title=e.title,
                period=e.period,
                impact=e.impact,
            )
            for e in upcoming
        )
    return vanished


def prune(engine: Engine, now: datetime) -> None:
    cutoff = int((now - KEEP_PAST).timestamp())
    with Session(engine) as session, session.begin():
        session.execute(delete(MacroEventRow).where(MacroEventRow.t < cutoff))


def events_between(
    session: Session, start: int, end: int, minimum: Impact = "low"
) -> list[MacroEventRow]:
    """Rows with `start <= t < end` of at least impact `minimum`, soonest first (ties: higher
    impact first)."""
    wanted = IMPACTS[IMPACTS.index(minimum) :]
    rows = session.scalars(
        select(MacroEventRow).where(
            MacroEventRow.t >= start, MacroEventRow.t < end, MacroEventRow.impact.in_(wanted)
        )
    )
    rank: dict[str, int] = {name: i for i, name in enumerate(IMPACTS)}
    return sorted(rows, key=lambda r: (r.t, -rank.get(r.impact, 0), r.slug))


def load_state(session: Session) -> dict[str, Any]:
    """`{source: {"updatedAt": unix seconds rows were last stored, "error": str | None,
    "nextAt": unix seconds of the earliest next request (fetched sources)}}`."""
    row = session.get(AppMeta, STATE_KEY)
    return dict(row.value) if row is not None and isinstance(row.value, dict) else {}


def fetch_due(engine: Engine, source: str, now: datetime) -> bool:
    """Whether the document of `source` may be requested (see `record_state`)."""
    with Session(engine) as session:
        entry = load_state(session).get(source)
    next_at = entry.get("nextAt") if isinstance(entry, dict) else None
    return not isinstance(next_at, int) or now.timestamp() >= next_at


def record_state(
    engine: Engine,
    source: str,
    now: datetime,
    error: str | None,
    *,
    stored: bool = False,
    next_at: datetime | None = None,
) -> None:
    """`stored`: rows were written although there is an `error` (some release types vanished).
    `next_at`: the document is not requested before."""
    with Session(engine) as session, session.begin():
        state = load_state(session)
        previous = state.get(source) or {}
        updated = previous.get("updatedAt")
        if error is None or stored:
            updated = int(now.timestamp())
        state[source] = {"updatedAt": updated, "error": error}
        if next_at is not None:
            state[source]["nextAt"] = int(next_at.timestamp())
        row = session.get(AppMeta, STATE_KEY)
        if row is None:
            session.add(AppMeta(key=STATE_KEY, value=state, updated_at=now))
        else:
            row.value = state
            row.updated_at = now
