"""When digests are due (docs/digest.md). Pure date arithmetic; exchange days come from
`services/holidays.py`, wall-clock times from the instance zone (DST-safe: a local time is
turned into an instant per day, never added to the previous one)."""

from collections.abc import Sequence
from datetime import UTC, date, datetime, time, timedelta
from zoneinfo import ZoneInfo

from ..holidays import close_time, is_trading_day, next_trading_day, previous_trading_day

#: A pre-open digest is still sent this long after its time (a restart in between); later it
#: would be news from the past, so that day's edition is skipped.
GRACE = timedelta(hours=3)


def parse_time(text: str) -> time:
    hh, _, mm = text.partition(":")
    return time(int(hh), int(mm))


def preopen_window(day: date, at: str, zone: ZoneInfo) -> tuple[datetime, datetime]:
    """`[at, at + GRACE)` of `day` in `zone`, UTC."""
    start = datetime.combine(day, parse_time(at), zone).astimezone(UTC)
    return start, start + GRACE


def preopen_due(now: datetime, at: str, zone: ZoneInfo, extra: Sequence[date]) -> date | None:
    """Today's (zone) date when a pre-open digest set for `at` is due now, else None. Only on
    trading days."""
    today = now.astimezone(zone).date()
    if not is_trading_day(today, extra=extra):
        return None
    start, end = preopen_window(today, at, zone)
    return today if start <= now < end else None


def close_day(now: datetime, zone: ZoneInfo, extra: Sequence[date]) -> date:
    """The latest session whose close has passed (what a close digest sent now is about)."""
    local = now.astimezone(zone)
    today = local.date()
    if is_trading_day(today, extra=extra) and local.time() >= close_time(today, extra=extra):
        return today
    return previous_trading_day(today, extra=extra)


def preopen_day(now: datetime, zone: ZoneInfo, extra: Sequence[date]) -> date:
    """The trading day a pre-open digest sent now is for: today, or the next one."""
    today = now.astimezone(zone).date()
    return today if is_trading_day(today, extra=extra) else next_trading_day(today, extra=extra)


def next_preopen(now: datetime, at: str, zone: ZoneInfo, extra: Sequence[date]) -> datetime:
    """The next start of a pre-open digest set for `at` after `now`, UTC."""
    day = preopen_day(now, zone, extra)
    start, _ = preopen_window(day, at, zone)
    if start <= now:
        start, _ = preopen_window(next_trading_day(day, extra=extra), at, zone)
    return start
