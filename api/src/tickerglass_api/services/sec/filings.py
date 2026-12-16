"""The SEC filings feed (docs/sec.md): 10-K / 10-Q / 8-K and the other forms of a US-listed
symbol from EDGAR's submissions list, stored in `sec_filings` and served by
`GET /api/filings/{symbol}`.

Instance-wide data. Refreshed on read when a CIK was last checked more than an hour ago; the
refresh shares the per-CIK lock and the submissions fetch with the insider trades, so either
feature's refresh also refreshes the other's list. When SEC is unreachable the stored rows are
served with `stale: true`.
"""

import logging
from datetime import timedelta
from typing import Any

from sqlalchemy import select
from sqlalchemy.orm import Session

from ...models import SecFetchState, SecFiling
from ...providers.base import ProviderError, UpstreamUnavailable
from .base import RETRY_AFTER_FAILURE, SecSource, filing_index_url, utc
from .client import SecClient
from .submissions import GROUPS, fetch_submissions, filing_group, store_filings

log = logging.getLogger(__name__)

DEFAULT_LIMIT = 100
MAX_LIMIT = 300
#: How long a CIK's filings list counts as current on a read.
FILINGS_FRESH = timedelta(hours=1)
DOC_URL = "https://www.sec.gov/Archives/edgar/data/{cik}/{folder}/{doc}"


class FilingsService(SecSource):
    # ------------------------------------------------------------------ public

    def get(
        self, symbol: str, limit: int = DEFAULT_LIMIT, group: str | None = None
    ) -> dict[str, Any]:
        """The payload of `GET /api/filings/{symbol}`. `UpstreamUnavailable` / `ProviderError`
        only when SEC fails and nothing is stored to show. `group` keeps one group's forms."""
        limit = max(1, min(limit, MAX_LIMIT))
        upper = symbol.strip().upper()
        status, hit = self.resolve(upper)
        client = self.client()
        if hit is None or client is None:
            return self._empty(upper, status)
        cik, name = hit
        stale = False
        try:
            self.refresh(cik, client)
        except (UpstreamUnavailable, ProviderError) as exc:
            if not self._has_data(cik):
                raise
            log.info("SEC filings refresh for CIK %s failed (%s): serving stored rows", cik, exc)
            stale = True
        return self._payload(upper, cik, name, limit, group, stale)

    def refresh(
        self, cik: int, client: SecClient | None = None, max_age: timedelta = FILINGS_FRESH
    ) -> None:
        """Fetch the submissions of `cik` unless they were checked less than `max_age` ago.
        `UpstreamUnavailable` while SEC failed a moment ago or fails now."""
        client = client or self.client()
        if client is None:
            raise ProviderError("SEC EDGAR is not configured")
        with self._cik_lock(cik):
            now = self._now()
            with Session(self._engine) as session:
                state = session.get(SecFetchState, cik)
                if state is not None:
                    if (
                        state.filings_checked_at is not None
                        and now - utc(state.filings_checked_at) < max_age
                    ):
                        return
                    if (
                        state.last_attempt is not None
                        and now - utc(state.last_attempt) < RETRY_AFTER_FAILURE
                    ):
                        raise UpstreamUnavailable("SEC EDGAR failed recently; not retrying yet")
            try:
                subs = fetch_submissions(cik, client)
            except UpstreamUnavailable:
                self._write_state(cik, last_attempt=now)
                raise
            store_filings(self._engine, cik, subs, now)
            self._write_state(cik, filings_checked_at=now, last_attempt=None)

    # ------------------------------------------------------------------ payload

    def _empty(self, symbol: str, status: str) -> dict[str, Any]:
        return {
            "symbol": symbol,
            "status": status,
            "cik": None,
            "name": None,
            "stale": False,
            "updated_at": None,
            "filings": [],
        }

    def _has_data(self, cik: int) -> bool:
        with Session(self._engine) as session:
            state = session.get(SecFetchState, cik)
            return (state is not None and state.filings_checked_at is not None) or (
                session.scalar(select(SecFiling.accession).where(SecFiling.cik == cik)) is not None
            )

    def _payload(
        self, symbol: str, cik: int, name: str, limit: int, group: str | None, stale: bool
    ) -> dict[str, Any]:
        with Session(self._engine) as session:
            rows = list(
                session.scalars(
                    select(SecFiling)
                    .where(SecFiling.cik == cik)
                    .order_by(
                        SecFiling.filed.desc(),
                        SecFiling.accepted_at.desc(),
                        SecFiling.accession.desc(),
                    )
                )
            )
            state = session.get(SecFetchState, cik)
            checked = (
                utc(state.filings_checked_at).isoformat()
                if state is not None and state.filings_checked_at is not None
                else None
            )
        if group is not None:
            rows = [r for r in rows if filing_group(r.form) == group]
        return {
            "symbol": symbol,
            "status": "ok",
            "cik": cik,
            "name": name,
            "stale": stale,
            "updated_at": checked,
            "filings": [filing_json(cik, r) for r in rows[:limit]],
        }


def items_list(items: str | None) -> list[str]:
    return [i.strip() for i in items.split(",") if i.strip()] if items else []


def filing_json(cik: int, row: SecFiling) -> dict[str, Any]:
    return {
        "accession": row.accession,
        "form": row.form,
        "group": filing_group(row.form),
        "filed": row.filed.isoformat(),
        "accepted": utc(row.accepted_at).isoformat() if row.accepted_at is not None else None,
        "report_date": row.report_date.isoformat() if row.report_date is not None else None,
        "description": row.description,
        "items": items_list(row.items),
        "url": filing_index_url(cik, row.accession),
        "doc_url": (
            DOC_URL.format(cik=cik, folder=row.accession.replace("-", ""), doc=row.primary_doc)
            if row.primary_doc
            else None
        ),
    }


__all__ = ["GROUPS", "FilingsService", "filing_json", "items_list"]
