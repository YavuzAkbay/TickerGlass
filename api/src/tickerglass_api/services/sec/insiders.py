"""Insider trades from SEC Form 4 filings (docs/sec.md): ticker -> CIK, the filings list, the
incremental download and parse, storage and the payload of `GET /api/insiders/{symbol}`.

Instance-wide data (no owner). Refreshed on read: a CIK is checked at most every 6 hours, only
accessions not stored yet are downloaded, and one lock per CIK lets concurrent reads share a
single refresh. When SEC is unreachable the stored rows are served with `stale: true`.
"""

import logging
import re
from collections.abc import Sequence
from datetime import UTC, date, datetime, time, timedelta
from typing import Any

from sqlalchemy import delete, select
from sqlalchemy.orm import Session

from ...models import InsiderTrade, SecFetchState, SecSkippedFiling
from ...providers.base import ProviderError, UpstreamUnavailable
from .base import (
    RETRY_AFTER_FAILURE,
    SecSource,
    filing_index_url,
    insert_ignore,
    sec_ticker,
    utc,
)
from .client import SecClient
from .form4 import Form4Error, parse_form4
from .submissions import Submissions, fetch_submissions, store_filings

__all__ = ["InsiderService", "filing_index_url", "sec_ticker", "summary_of"]

log = logging.getLogger(__name__)

ARCHIVE_URL = "https://www.sec.gov/Archives/edgar/data/{cik}/{folder}/{doc}"

DEFAULT_DAYS = 365
MAX_DAYS = 730
SUMMARY_DAYS = 90
MAX_FILINGS = 80
#: How long a CIK's filings list counts as current.
FILINGS_FRESH = timedelta(hours=6)
#: Open-market transaction codes the summary counts.
BUY, SELL = "P", "S"

_DOC = re.compile(r"[A-Za-z0-9][A-Za-z0-9._-]*\.xml", re.IGNORECASE)


def _day_ts(day: date) -> int:
    return int(datetime.combine(day, time.min, tzinfo=UTC).timestamp())


def _document_name(primary: str) -> str | None:
    """The raw XML name of a filing: `xslF345X05/wk-form4.xml` is the rendered view, the XML sits
    next to it at the filing's root."""
    parts = primary.split("/")
    if len(parts) == 2 and parts[0].lower().startswith("xsl"):
        primary = parts[1]
    return primary if _DOC.fullmatch(primary) else None


class InsiderService(SecSource):
    # ------------------------------------------------------------------ public

    def get(self, symbol: str, days: int = DEFAULT_DAYS) -> dict[str, Any]:
        """The payload of `GET /api/insiders/{symbol}` (docs/sec.md). `UpstreamUnavailable` /
        `ProviderError` only when SEC fails and nothing is stored to show."""
        days = max(1, min(days, MAX_DAYS))
        upper = symbol.strip().upper()
        status, hit = self.resolve(upper)
        client = self.client()
        if hit is None or client is None:
            return self._empty(upper, status)
        cik, name = hit
        stale = False
        try:
            self._refresh(cik, days, client)
        except (UpstreamUnavailable, ProviderError) as exc:
            if not self._has_data(cik):
                raise
            log.info("SEC refresh for CIK %s failed (%s): serving stored rows", cik, exc)
            stale = True
        return self._payload(upper, cik, name, days, stale)

    def refresh(self, symbol: str, days: int = SUMMARY_DAYS) -> int:
        """Bring the stored filings of `symbol` up to date (same locks, freshness, back-off and
        caps as a read) and return how many SEC requests that took (0 for an unsupported or
        unknown symbol or a fresh one). `UpstreamUnavailable` / `ProviderError` as `get`."""
        days = max(1, min(days, MAX_DAYS))
        status, hit = self.resolve(symbol.strip().upper())
        client = self.client()
        if hit is None or client is None:
            return 0
        self._refresh(hit[0], days, client)
        return client.requests

    # ------------------------------------------------------------------ payload

    def _empty(self, symbol: str, status: str) -> dict[str, Any]:
        return {
            "symbol": symbol,
            "status": status,
            "cik": None,
            "name": None,
            "stale": False,
            "updated_at": None,
            "trades": [],
            "summary": _summary([], SUMMARY_DAYS),
        }

    def _has_data(self, cik: int) -> bool:
        with Session(self._engine) as session:
            state = session.get(SecFetchState, cik)
            return (state is not None and state.checked_at is not None) or (
                session.scalar(select(InsiderTrade.accession).where(InsiderTrade.cik == cik))
                is not None
            )

    def _payload(self, symbol: str, cik: int, name: str, days: int, stale: bool) -> dict[str, Any]:
        today = self._now().date()
        since = today - timedelta(days=max(days, SUMMARY_DAYS))
        with Session(self._engine) as session:
            rows = session.scalars(
                select(InsiderTrade)
                .where(InsiderTrade.cik == cik, InsiderTrade.trade_date >= since)
                .order_by(
                    InsiderTrade.trade_date.desc(),
                    InsiderTrade.filed.desc(),
                    InsiderTrade.accession.desc(),
                    InsiderTrade.seq,
                )
            ).all()
            state = session.get(SecFetchState, cik)
            checked = (
                utc(state.checked_at).isoformat()
                if state is not None and state.checked_at is not None
                else None
            )
            summary = summary_of(session, cik, today)
        rows = _drop_superseded(rows)
        cutoff = today - timedelta(days=days)
        trades = [_trade_json(cik, r) for r in rows if r.trade_date >= cutoff]
        return {
            "symbol": symbol,
            "status": "ok",
            "cik": cik,
            "name": name,
            "stale": stale,
            "updated_at": checked,
            "trades": trades,
            "summary": summary,
        }

    # ------------------------------------------------------------------ filings

    def _refresh(self, cik: int, days: int, client: SecClient) -> None:
        with self._cik_lock(cik):
            now = self._now()
            # At least the summary's window, so a short `days` never leaves it thin.
            cutoff = now.date() - timedelta(days=max(days, SUMMARY_DAYS))
            with Session(self._engine) as session:
                state = session.get(SecFetchState, cik)
                if state is not None:
                    covered = state.covered_since is not None and state.covered_since <= cutoff
                    if (
                        state.checked_at is not None
                        and covered
                        and now - utc(state.checked_at) < FILINGS_FRESH
                    ):
                        return
                    if (
                        state.last_attempt is not None
                        and now - utc(state.last_attempt) < RETRY_AFTER_FAILURE
                    ):
                        raise UpstreamUnavailable("SEC EDGAR failed recently; not retrying yet")
            try:
                self._fetch_filings(cik, cutoff, now, client)
            except UpstreamUnavailable:
                self._write_state(cik, last_attempt=now)
                raise

    def _fetch_filings(self, cik: int, cutoff: date, now: datetime, client: SecClient) -> None:
        subs = fetch_submissions(cik, client)
        # The same answer feeds the filings feed.
        store_filings(self._engine, cik, subs, now)
        self._write_state(cik, filings_checked_at=now)
        filings = _recent_form4(subs)
        in_window = [f for f in filings if f[1] >= cutoff]
        with Session(self._engine) as session:
            known = set(
                session.scalars(
                    select(InsiderTrade.accession).where(InsiderTrade.cik == cik).distinct()
                )
            )
            known |= set(
                session.scalars(
                    select(SecSkippedFiling.accession).where(SecSkippedFiling.cik == cik)
                )
            )
        unknown = [f for f in in_window if f[0] not in known]
        # The cap counts filings still to fetch, so a backfill continues on the next read.
        capped = len(unknown) > MAX_FILINGS
        for accession, filed, doc in unknown[:MAX_FILINGS]:
            self._download(cik, accession, filed, doc, client)
        with Session(self._engine) as session, session.begin():
            session.execute(
                delete(InsiderTrade).where(
                    InsiderTrade.cik == cik,
                    InsiderTrade.trade_date < now.date() - timedelta(days=MAX_DAYS + 30),
                )
            )
        if capped:
            self._write_state(cik, last_attempt=None)
            return
        with Session(self._engine) as session:
            state = session.get(SecFetchState, cik)
            old = state.covered_since if state is not None else None
        covered_since = min(old, cutoff) if old is not None else cutoff
        self._write_state(
            cik,
            checked_at=now,
            last_accession=filings[0][0] if filings else None,
            covered_since=covered_since,
            last_attempt=None,
        )

    def _download(self, cik: int, accession: str, filed: date, doc: str, client: SecClient) -> None:
        url = ARCHIVE_URL.format(cik=cik, folder=accession.replace("-", ""), doc=doc)
        try:
            body = client.get_bytes(url)
        except ProviderError as exc:
            if isinstance(exc, UpstreamUnavailable):
                raise
            log.info("skipping filing %s: %s", accession, exc)
            self._skip(cik, accession)
            return
        try:
            form = parse_form4(body)
        except Form4Error as exc:
            log.info("skipping filing %s: %s", accession, exc)
            self._skip(cik, accession)
            return
        if form.issuer_cik is not None and form.issuer_cik != cik:
            self._skip(cik, accession)
            return
        owner = "; ".join(form.owners)[:400]
        role = "; ".join(form.roles)[:400]
        rows = [
            {
                "accession": accession,
                "seq": i,
                "cik": cik,
                "filed": filed,
                "trade_date": t.date,
                "owner": owner,
                "owner_key": ",".join(str(c) for c in form.owner_ciks)[:200],
                "period": form.period,
                "amendment": form.amendment,
                "role": role,
                "code": t.code[:4],
                "acquired": t.acquired,
                "shares": t.shares,
                "price": t.price,
                "owned_after": t.owned_after,
                "derivative": t.derivative,
            }
            for i, t in enumerate(form.trades)
        ]
        if rows:
            with Session(self._engine) as session, session.begin():
                insert_ignore(session, InsiderTrade, rows)
        else:
            self._skip(cik, accession)

    def _skip(self, cik: int, accession: str) -> None:
        """Remember a filing that will never yield trades; entries older than the longest
        window (plus slack) are dropped, which bounds the table."""
        now = self._now()
        with Session(self._engine) as session, session.begin():
            session.execute(
                delete(SecSkippedFiling).where(
                    SecSkippedFiling.created_at < now - timedelta(days=MAX_DAYS + 60)
                )
            )
            insert_ignore(
                session, SecSkippedFiling, [{"accession": accession, "cik": cik, "created_at": now}]
            )


def _recent_form4(subs: Submissions) -> list[tuple[str, date, str]]:
    """`(accession, filing date, XML name)` of the Form 4 / 4/A entries of a submissions answer,
    newest first. Entries without a usable document name are dropped."""
    out: list[tuple[str, date, str]] = []
    for f in subs.filings:
        if f.form not in ("4", "4/A"):
            continue
        name = _document_name(f.primary_doc)
        if name is not None:
            out.append((f.accession, f.filed, name))
    out.sort(key=lambda f: f[1], reverse=True)
    return out


def _drop_superseded(rows: Sequence[InsiderTrade]) -> list[InsiderTrade]:
    """A 4/A replaces the earlier filings with the same reporting owners and period of report
    (the original and older amendments); filings filed after it, and two originals alone, stay.
    Rows without both owner key and period are never grouped."""
    newest: dict[tuple[str, date], tuple[date, str]] = {}
    for r in rows:
        if r.amendment and r.owner_key and r.period is not None:
            key = (r.owner_key, r.period)
            newest[key] = max(newest.get(key, (r.filed, r.accession)), (r.filed, r.accession))
    out: list[InsiderTrade] = []
    for r in rows:
        latest = newest.get((r.owner_key, r.period)) if r.owner_key and r.period else None
        if latest is None or (r.filed, r.accession) >= latest:
            out.append(r)
    return out


def _value(row: InsiderTrade) -> float | None:
    return round(row.shares * row.price, 2) if row.price is not None else None


def _trade_json(cik: int, row: InsiderTrade) -> dict[str, Any]:
    return {
        "accession": row.accession,
        "filed": row.filed.isoformat(),
        "date": row.trade_date.isoformat(),
        "t": _day_ts(row.trade_date),
        "owner": row.owner,
        "role": row.role,
        "code": row.code,
        "acquired": row.acquired,
        "shares": row.shares,
        "price": row.price,
        "value": _value(row),
        "owned_after": row.owned_after,
        "derivative": row.derivative,
        "url": filing_index_url(cik, row.accession),
    }


def summary_of(session: Session, cik: int, today: date) -> dict[str, Any]:
    """The 90-day summary of one issuer from the stored rows (after the 4/A dedupe). The panel
    payload and the screener's insider sweep both use this one function."""
    rows = session.scalars(
        select(InsiderTrade).where(
            InsiderTrade.cik == cik,
            InsiderTrade.trade_date >= today - timedelta(days=SUMMARY_DAYS),
        )
    ).all()
    return _summary(_drop_superseded(rows), SUMMARY_DAYS)


def _summary(rows: Sequence[InsiderTrade], days: int) -> dict[str, Any]:
    """Open-market purchases and sales (codes P / S, not derivative) of `rows`."""
    buys = [r for r in rows if r.code == BUY and not r.derivative]
    sells = [r for r in rows if r.code == SELL and not r.derivative]
    buy_value = round(sum(_value(r) or 0.0 for r in buys), 2)
    sell_value = round(sum(_value(r) or 0.0 for r in sells), 2)
    buy_shares = sum(r.shares for r in buys)
    sell_shares = sum(r.shares for r in sells)
    return {
        "days": days,
        "buys": len(buys),
        "sells": len(sells),
        "buy_shares": buy_shares,
        "sell_shares": sell_shares,
        "net_shares": buy_shares - sell_shares,
        "buy_value": buy_value,
        "sell_value": sell_value,
        "net_value": round(buy_value - sell_value, 2),
        "buyers": len({r.owner_key or r.owner for r in buys}),
        "sellers": len({r.owner_key or r.owner for r in sells}),
    }
