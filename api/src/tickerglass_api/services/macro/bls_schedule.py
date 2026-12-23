"""BLS releases, a checked-in table: BLS answers 403 to scripts and we do not disguise the
client to get past that.

Source: the BLS 2027 schedule page (https://www.bls.gov/schedule/2027/home.htm). The dates were
cross-checked with OMB's FY2027 schedule of Principal Federal Economic Indicators on 2026-12-22,
except JOLTS, which is not in the OMB list.

Updating for the next year (once a year, when BLS publishes it): open
https://www.bls.gov/schedule/<year>/home.htm in a browser, copy the date, Eastern time and
reference period of the Employment Situation, CPI, PPI, U.S. Import and Export Price Indexes,
JOLTS, Employment Cost Index and Productivity and Costs releases into `BLS_RELEASES` (sorted by
date, keep the rows still ahead), set `COVERED_UNTIL` and the counts in `tests/test_macro.py`.
"""

from datetime import date, time
from typing import NamedTuple

from .catalogue import MacroEvent, event
from .parsers import et_timestamp


class BlsRelease(NamedTuple):
    day: date
    #: New York wall-clock time.
    at: time
    slug: str
    period: str


def _r(day: str, at: str, slug: str, period: str) -> BlsRelease:
    return BlsRelease(date.fromisoformat(day), time.fromisoformat(at), slug, period)


#: The last day the table covers (inclusive).
COVERED_UNTIL = date(2027, 12, 31)

BLS_RELEASES: tuple[BlsRelease, ...] = (
    _r("2027-01-05", "10:00", "jolts", "November 2026"),
    _r("2027-01-08", "08:30", "empsit", "December 2026"),
    _r("2027-01-13", "08:30", "cpi", "December 2026"),
    _r("2027-01-14", "08:30", "ppi", "December 2026"),
    _r("2027-01-15", "08:30", "import_prices", "December 2026"),
    _r("2027-01-29", "08:30", "eci", "4th Quarter 2026"),
    _r("2027-02-02", "10:00", "jolts", "December 2026"),
    _r("2027-02-04", "08:30", "productivity", "4th Quarter 2026 (preliminary)"),
    _r("2027-02-05", "08:30", "empsit", "January 2027"),
    _r("2027-02-11", "08:30", "cpi", "January 2027"),
    _r("2027-02-12", "08:30", "ppi", "January 2027"),
    _r("2027-02-17", "08:30", "import_prices", "January 2027"),
    _r("2027-03-04", "08:30", "productivity", "4th Quarter 2026 (revised)"),
    _r("2027-03-05", "08:30", "empsit", "February 2027"),
    _r("2027-03-09", "10:00", "jolts", "January 2027"),
    _r("2027-03-10", "08:30", "cpi", "February 2027"),
    _r("2027-03-12", "08:30", "ppi", "February 2027"),
    _r("2027-03-17", "08:30", "import_prices", "February 2027"),
    _r("2027-03-30", "10:00", "jolts", "February 2027"),
    _r("2027-04-02", "08:30", "empsit", "March 2027"),
    _r("2027-04-13", "08:30", "cpi", "March 2027"),
    _r("2027-04-14", "08:30", "ppi", "March 2027"),
    _r("2027-04-16", "08:30", "import_prices", "March 2027"),
    _r("2027-04-30", "08:30", "eci", "1st Quarter 2027"),
    _r("2027-05-04", "10:00", "jolts", "March 2027"),
    _r("2027-05-06", "08:30", "productivity", "1st Quarter 2027 (preliminary)"),
    _r("2027-05-07", "08:30", "empsit", "April 2027"),
    _r("2027-05-12", "08:30", "cpi", "April 2027"),
    _r("2027-05-13", "08:30", "ppi", "April 2027"),
    _r("2027-05-14", "08:30", "import_prices", "April 2027"),
    _r("2027-06-02", "10:00", "jolts", "April 2027"),
    _r("2027-06-03", "08:30", "productivity", "1st Quarter 2027 (revised)"),
    _r("2027-06-04", "08:30", "empsit", "May 2027"),
    _r("2027-06-10", "08:30", "cpi", "May 2027"),
    _r("2027-06-11", "08:30", "ppi", "May 2027"),
    _r("2027-06-16", "08:30", "import_prices", "May 2027"),
    _r("2027-06-29", "10:00", "jolts", "May 2027"),
    _r("2027-07-02", "08:30", "empsit", "June 2027"),
    _r("2027-07-14", "08:30", "cpi", "June 2027"),
    _r("2027-07-15", "08:30", "ppi", "June 2027"),
    _r("2027-07-16", "08:30", "import_prices", "June 2027"),
    _r("2027-07-30", "08:30", "eci", "2nd Quarter 2027"),
    _r("2027-08-03", "10:00", "jolts", "June 2027"),
    _r("2027-08-05", "08:30", "productivity", "2nd Quarter 2027 (preliminary)"),
    _r("2027-08-06", "08:30", "empsit", "July 2027"),
    _r("2027-08-10", "08:30", "ppi", "July 2027"),
    _r("2027-08-11", "08:30", "cpi", "July 2027"),
    _r("2027-08-13", "08:30", "import_prices", "July 2027"),
    _r("2027-08-31", "10:00", "jolts", "July 2027"),
    _r("2027-09-02", "08:30", "productivity", "2nd Quarter 2027 (revised)"),
    _r("2027-09-03", "08:30", "empsit", "August 2027"),
    _r("2027-09-10", "08:30", "ppi", "August 2027"),
    _r("2027-09-14", "08:30", "cpi", "August 2027"),
    _r("2027-09-17", "08:30", "import_prices", "August 2027"),
    _r("2027-10-05", "10:00", "jolts", "August 2027"),
    _r("2027-10-08", "08:30", "empsit", "September 2027"),
    _r("2027-10-14", "08:30", "cpi", "September 2027"),
    _r("2027-10-15", "08:30", "ppi", "September 2027"),
    _r("2027-10-19", "08:30", "import_prices", "September 2027"),
    _r("2027-10-29", "08:30", "eci", "3rd Quarter 2027"),
    _r("2027-11-02", "10:00", "jolts", "September 2027"),
    _r("2027-11-04", "08:30", "productivity", "3rd Quarter 2027 (preliminary)"),
    _r("2027-11-05", "08:30", "empsit", "October 2027"),
    _r("2027-11-10", "08:30", "cpi", "October 2027"),
    _r("2027-11-12", "08:30", "ppi", "October 2027"),
    _r("2027-11-16", "08:30", "import_prices", "October 2027"),
    _r("2027-12-01", "10:00", "jolts", "October 2027"),
    _r("2027-12-03", "08:30", "empsit", "November 2027"),
    _r("2027-12-07", "08:30", "productivity", "3rd Quarter 2027 (revised)"),
    _r("2027-12-10", "08:30", "cpi", "November 2027"),
    _r("2027-12-15", "08:30", "ppi", "November 2027"),
    _r("2027-12-16", "08:30", "import_prices", "November 2027"),
)


def bls_events() -> list[MacroEvent]:
    return [event(r.slug, et_timestamp(r.day, r.at), r.period) for r in BLS_RELEASES]
