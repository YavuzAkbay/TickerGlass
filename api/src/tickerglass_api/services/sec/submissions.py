"""EDGAR's submissions answer (`data.sec.gov/submissions/CIK##########.json`), the one fetch that
serves both insider trades and the filings feed: the parsed `filings.recent` rows, the form
groups, and the upsert into `sec_filings` (docs/sec.md)."""

import re
from dataclasses import dataclass
from datetime import UTC, date, datetime, timedelta
from typing import Any

from sqlalchemy import Engine, delete
from sqlalchemy.orm import Session

from ...models import SecFiling
from ...providers.base import ProviderError
from .base import insert_ignore
from .client import SecClient

SUBMISSIONS_URL = "https://data.sec.gov/submissions/CIK{cik:010d}.json"

#: Filings kept (and shown) for this long; older rows are pruned per CIK on refresh.
KEEP_DAYS = 730
#: Ownership forms: Form 3 / 4 / 5 are the insider trades' business, not the feed's.
INSIDER_FORMS = frozenset({"3", "4", "5"})

_ACCESSION = re.compile(r"\d{10}-\d{2}-\d{6}")
_DOC_PATH = re.compile(r"[A-Za-z0-9][A-Za-z0-9._-]*(?:/[A-Za-z0-9][A-Za-z0-9._-]*)*")

GROUPS = ("periodic", "current", "ownership", "proxy", "offering", "other")
_PERIODIC = {"10-K", "10-Q", "20-F", "40-F", "10-KT"}
_CURRENT = {"8-K", "6-K"}
_OWNERSHIP = {"SC 13D", "SC 13G", "SCHEDULE 13D", "SCHEDULE 13G"}
_PROXY = {"DEF 14A", "DEFA14A", "PRE 14A"}
_OFFERING = {"S-1", "S-3", "F-1", "F-3"}


def base_form(form: str) -> str:
    """The form without its amendment suffix (`10-K/A` -> `10-K`)."""
    text = form.strip().upper()
    return text[:-2] if text.endswith("/A") else text


def filing_group(form: str) -> str:
    """The group a form belongs to: periodic, current, ownership, proxy, offering or other."""
    base = base_form(form)
    if base in _PERIODIC:
        return "periodic"
    if base in _CURRENT:
        return "current"
    if base in _OWNERSHIP:
        return "ownership"
    if base in _PROXY:
        return "proxy"
    if base in _OFFERING or base.startswith("424B"):
        return "offering"
    return "other"


def is_insider_form(form: str) -> bool:
    return base_form(form) in INSIDER_FORMS


@dataclass(frozen=True)
class Filing:
    accession: str
    form: str
    filed: date
    accepted: datetime | None
    report_date: date | None
    primary_doc: str
    description: str | None
    items: str | None


@dataclass(frozen=True)
class Submissions:
    name: str
    #: Newest first (by filing date).
    filings: list[Filing]


def _column(recent: dict[str, Any], key: str, *, required: bool = False) -> list[Any]:
    value = recent.get(key)
    if isinstance(value, list):
        return value
    if required:
        raise ProviderError("SEC EDGAR: unexpected submissions answer")
    return []


def _day(value: Any) -> date | None:
    if not isinstance(value, str) or not value:
        return None
    try:
        return date.fromisoformat(value[:10])
    except ValueError:
        return None


def _stamp(value: Any) -> datetime | None:
    if not isinstance(value, str) or not value:
        return None
    try:
        parsed = datetime.fromisoformat(value)
    except ValueError:
        return None
    return parsed if parsed.tzinfo else parsed.replace(tzinfo=UTC)


def _text(column: list[Any], i: int, limit: int) -> str | None:
    value = column[i] if i < len(column) else None
    if not isinstance(value, str) or not value.strip():
        return None
    return value.strip()[:limit]


def parse_submissions(data: Any) -> Submissions:
    """The `filings.recent` rows of a submissions answer; rows with a malformed accession,
    form or filing date are dropped, the optional columns may be missing altogether."""
    try:
        recent = data["filings"]["recent"]
        if not isinstance(recent, dict):
            raise TypeError
    except (KeyError, TypeError):
        raise ProviderError("SEC EDGAR: unexpected submissions answer") from None
    accessions = _column(recent, "accessionNumber", required=True)
    forms = _column(recent, "form", required=True)
    dates = _column(recent, "filingDate", required=True)
    accepted = _column(recent, "acceptanceDateTime")
    reports = _column(recent, "reportDate")
    docs = _column(recent, "primaryDocument")
    descriptions = _column(recent, "primaryDocDescription")
    items = _column(recent, "items")
    out: list[Filing] = []
    for i, (acc, form, filed) in enumerate(zip(accessions, forms, dates, strict=False)):
        day = _day(filed)
        if (
            not isinstance(acc, str)
            or not _ACCESSION.fullmatch(acc)
            or not isinstance(form, str)
            or not form.strip()
            or day is None
        ):
            continue
        doc = _text(docs, i, 255) or ""
        out.append(
            Filing(
                accession=acc,
                form=form.strip()[:20],
                filed=day,
                accepted=_stamp(accepted[i]) if i < len(accepted) else None,
                report_date=_day(reports[i]) if i < len(reports) else None,
                primary_doc=doc if _DOC_PATH.fullmatch(doc) else "",
                description=_text(descriptions, i, 200),
                items=_text(items, i, 200),
            )
        )
    out.sort(key=lambda f: f.filed, reverse=True)
    name = data.get("name") if isinstance(data, dict) else None
    return Submissions(name=name if isinstance(name, str) else "", filings=out)


def fetch_submissions(cik: int, client: SecClient) -> Submissions:
    return parse_submissions(client.get_json(SUBMISSIONS_URL.format(cik=cik)))


def store_filings(engine: Engine, cik: int, subs: Submissions, now: datetime) -> None:
    """Upsert the feed's rows (everything but Forms 3 / 4 / 5) of the last two years and prune
    the older ones of this CIK."""
    cutoff = now.date() - timedelta(days=KEEP_DAYS)
    rows = [
        {
            "accession": f.accession,
            "cik": cik,
            "form": f.form,
            "filed": f.filed,
            "accepted_at": f.accepted,
            "report_date": f.report_date,
            "primary_doc": f.primary_doc,
            "description": f.description,
            "items": f.items,
        }
        for f in subs.filings
        if f.filed >= cutoff and not is_insider_form(f.form)
    ]
    with Session(engine) as session, session.begin():
        insert_ignore(session, SecFiling, rows)
        session.execute(delete(SecFiling).where(SecFiling.cik == cik, SecFiling.filed < cutoff))
