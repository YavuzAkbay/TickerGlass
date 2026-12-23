"""Weekly jobless claims, from the publication rule: Thursday 08:30 ET, Wednesday when that
Thursday is a federal holiday."""

from datetime import date, time, timedelta

from .catalogue import MacroEvent, event
from .parsers import et_timestamp

CLAIMS_TIME = time(8, 30)
#: How far ahead claims dates are generated (the endpoint serves at most 90 days).
HORIZON_DAYS = 120
#: Fixed-date federal holidays as (month, day). A holiday observed on another day than its date
#: moves to a Monday or Friday, so for a Thursday only the date itself matters.
_FIXED = frozenset({(1, 1), (6, 19), (7, 4), (11, 11), (12, 25)})


def is_holiday_thursday(day: date) -> bool:
    """Whether the Thursday `day` is a federal holiday (the exchange calendar differs: it has no
    Veterans Day). Thanksgiving is the fourth Thursday of November."""
    return (day.month, day.day) in _FIXED or (day.month == 11 and 22 <= day.day <= 28)


def jobless_claims(today: date) -> list[MacroEvent]:
    """Releases from `today` on; the period is the week ending the Saturday before."""
    thursday = today + timedelta(days=(3 - today.weekday()) % 7)
    out: list[MacroEvent] = []
    while (thursday - today).days <= HORIZON_DAYS:
        day = thursday - timedelta(days=1) if is_holiday_thursday(thursday) else thursday
        week = thursday - timedelta(days=5)
        if day >= today:
            period = f"Week ending {week:%B} {week.day}, {week.year}"
            out.append(event("jobless_claims", et_timestamp(day, CLAIMS_TIME), period))
        thursday += timedelta(days=7)
    return out
