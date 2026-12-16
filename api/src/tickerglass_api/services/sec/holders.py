"""Institutional holders (docs/sec.md): the payload of `GET /api/holders/{symbol}` from the 13F
tables `f13.py` fills, and the ticker -> CUSIP map behind it.

Opt-in (`sec_config.holders`); until an ingest has run the status is `no_data`. A ticker's CUSIP
is resolved lazily on the first request: from the newest Schedule 13D/G filings of the issuer
(source `13g`, a CUSIP whose issuer prefix 13F knows), else by company name against the 13F
issuer names (source `name`, approximate). An admin may pin one (`manual`). Resolutions are
kept 30 days; an unresolved ticker is tried again after 30 days or once a newer ingest exists.
"""

import logging
from datetime import date, datetime, timedelta
from pathlib import Path
from typing import Any

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from ...models import F13Filer, F13Holder, F13Security, SecCusip, SecFiling
from ...providers.base import ProviderError, UpstreamUnavailable
from .base import SecSource, sec_ticker, utc
from .client import SecClient
from .config import holders_enabled
from .cusip import extract_cusips, is_common_class, normalize_name, title_class, valid_cusip
from .f13 import TOP_CLOSED, TOP_HOLDERS, Outcome, Progress, load_state, run_ingest
from .filings import DOC_URL, FilingsService
from .submissions import filing_group

log = logging.getLogger(__name__)

DEFAULT_LIMIT = 25
MAX_LIMIT = TOP_HOLDERS
RESOLVE_AFTER = timedelta(days=30)
#: Ownership filings read per issuer to find its CUSIP.
MAX_13G_DOCS = 3
_ZERO_SUMMARY = {
    "holders": 0,
    "holders_prev": 0,
    "shares": 0.0,
    "shares_prev": 0.0,
    "value": 0.0,
    "new": 0,
    "closed": 0,
    "increased": 0,
    "decreased": 0,
}


def _raw_doc(primary: str) -> str:
    """The document name without the rendering directory (`xslSCHEDULE_13G_X01/primary_doc.xml`
    is the HTML view of `primary_doc.xml`)."""
    parts = primary.split("/")
    return parts[-1] if len(parts) == 2 and parts[0].lower().startswith("xsl") else primary


def _day(text: Any) -> date | None:
    try:
        return date.fromisoformat(text) if isinstance(text, str) else None
    except ValueError:
        return None


class HoldersService(SecSource):
    def __init__(self, *args: Any, **kwargs: Any) -> None:
        super().__init__(*args, **kwargs)
        self._filings = FilingsService(
            self._engine,
            self._settings,
            send=self._send,
            clock=self._now,
            locks=self._cik_lock,
        )

    # ------------------------------------------------------------------ ingest

    def ingest(self, *, force: bool = False, progress: Progress | None = None) -> Outcome | None:
        """Download and store the newest 13F window (see `f13.run_ingest`). Blocking."""
        client = self.client()
        if client is None:
            raise ProviderError("SEC EDGAR is not configured")
        return run_ingest(
            self._engine,
            client,
            self._now(),
            force=force,
            progress=progress,
            work_parent=self._work_parent(),
        )

    def _work_parent(self) -> Path | None:
        """The directory of the SQLite database (the app data directory) for the ingest's temp
        files; None (the system temp directory) for other databases."""
        url = self._engine.url
        if url.get_backend_name() != "sqlite" or not url.database or url.database == ":memory:":
            return None
        return Path(url.database).resolve().parent

    # ------------------------------------------------------------------ payload

    def get(self, symbol: str, limit: int = DEFAULT_LIMIT) -> dict[str, Any]:
        """The payload of `GET /api/holders/{symbol}`. `UpstreamUnavailable` / `ProviderError`
        only when the symbol's CUSIP has to be resolved and SEC cannot be reached."""
        limit = max(1, min(limit, MAX_LIMIT))
        upper = symbol.strip().upper()
        ticker = sec_ticker(upper)
        if ticker is None:
            return self._empty(upper, "unsupported")
        client = self.client()
        if client is None:
            return self._empty(upper, "not_configured")
        if not holders_enabled(self._engine):
            return self._empty(upper, "disabled")
        state = load_state(self._engine)
        period = _day(state.get("period"))
        gen = state.get("gen")
        if period is None or not isinstance(gen, int):
            return self._empty(upper, "no_data")
        status, cusip, source = self._cusip_of(ticker, client, gen, state)
        if cusip is None:
            return self._empty(upper, status)
        return self._payload(
            upper, cusip, source, gen, period, _day(state.get("prev_period")), limit
        )

    def _empty(
        self, symbol: str, status: str, cusip: str | None = None, source: str | None = None
    ) -> dict[str, Any]:
        return {
            "symbol": symbol,
            "status": status,
            "cusip": cusip,
            "cusip_source": source,
            "issuer": None,
            "period": None,
            "prev_period": None,
            "summary": dict(_ZERO_SUMMARY),
            "holders": [],
            "closed": [],
        }

    def _payload(
        self,
        symbol: str,
        cusip: str,
        source: str | None,
        gen: int,
        period: date,
        prev_period: date | None,
        limit: int,
    ) -> dict[str, Any]:
        with Session(self._engine) as session:
            sec = session.get(F13Security, (gen, cusip))
            if sec is None:
                out = self._empty(symbol, "no_data", cusip, source)
                out["period"] = period.isoformat()
                out["prev_period"] = prev_period.isoformat() if prev_period else None
                return out
            rows = session.execute(
                select(F13Holder, F13Filer.name)
                .outerjoin(F13Filer, (F13Filer.cik == F13Holder.filer_cik) & (F13Filer.gen == gen))
                .where(F13Holder.gen == gen, F13Holder.cusip == cusip)
                .order_by(F13Holder.rank)
            ).all()
        holders: list[dict[str, Any]] = []
        closed: list[dict[str, Any]] = []
        for row, name in rows:
            label = name or f"CIK {row.filer_cik}"
            if row.shares > 0:
                if len(holders) < limit:
                    holders.append(_holder_json(row, label, prev_period is not None))
            else:
                closed.append({"cik": row.filer_cik, "name": label, "prev_shares": row.prev_shares})
        closed.sort(key=lambda c: -c["prev_shares"])
        return {
            "symbol": symbol,
            "status": "ok",
            "cusip": cusip,
            "cusip_source": source,
            "issuer": sec.issuer,
            "period": period.isoformat(),
            "prev_period": prev_period.isoformat() if prev_period else None,
            "summary": {
                "holders": sec.holders,
                "holders_prev": sec.holders_prev,
                "shares": sec.shares,
                "shares_prev": sec.shares_prev,
                "value": sec.value,
                "new": sec.new,
                "closed": sec.closed,
                "increased": sec.increased,
                "decreased": sec.decreased,
            },
            "holders": holders,
            "closed": closed[:TOP_CLOSED],
        }

    # ------------------------------------------------------------------ admin override

    def set_cusip(self, symbol: str, cusip: str | None) -> dict[str, Any]:
        """Pin (or, with None, forget) a ticker's CUSIP. `ValueError` for a symbol SEC does not
        cover or a CUSIP with a wrong check digit."""
        ticker = sec_ticker(symbol)
        if ticker is None:
            raise ValueError("only US tickers have a CUSIP lookup")
        with Session(self._engine) as session, session.begin():
            row = session.get(SecCusip, ticker)
            if cusip is None or not cusip.strip():
                if row is not None:
                    session.delete(row)
                return {"symbol": symbol.strip().upper(), "cusip": None, "source": None}
            value = cusip.strip().upper()
            if not valid_cusip(value):
                raise ValueError("not a valid CUSIP (nine characters with a correct check digit)")
            now = self._now()
            if row is None:
                session.add(SecCusip(ticker=ticker, cusip=value, source="manual", checked_at=now))
            else:
                row.cusip, row.source, row.checked_at = value, "manual", now
        return {"symbol": symbol.strip().upper(), "cusip": value, "source": "manual"}

    # ------------------------------------------------------------------ ticker -> CUSIP

    def _cusip_of(
        self, ticker: str, client: SecClient, gen: int, state: dict[str, Any]
    ) -> tuple[str, str | None, str | None]:
        """`(status, cusip, source)`: status is `unmapped` / `unknown` when no CUSIP is found;
        source is `13g`, `name`, `manual` or `ambiguous` (several share classes fit)."""
        now = self._now()
        with Session(self._engine) as session:
            row = session.get(SecCusip, ticker)
            known = (row.cusip, row.source, utc(row.checked_at)) if row is not None else None
        if known is not None:
            cusip, source, checked = known
            ingested = _stamp(state.get("ingested_at"))
            fresh = now - checked < RESOLVE_AFTER and not (
                cusip is None and ingested is not None and ingested > checked
            )
            if source == "manual" or fresh:
                return ("ok", cusip, source) if cusip else ("unmapped", None, None)
        status, hit = self.resolve(ticker)
        if hit is None:
            return status, None, None
        cik, name = hit
        found, how, cacheable = self._resolve_cusip(ticker, cik, name, gen, client)
        if cacheable:
            with Session(self._engine) as session, session.begin():
                row = session.get(SecCusip, ticker)
                if row is None:
                    session.add(
                        SecCusip(ticker=ticker, cusip=found, source=how or "none", checked_at=now)
                    )
                elif row.source != "manual":
                    row.cusip, row.source, row.checked_at = found, how or "none", now
        return ("ok", found, how) if found else ("unmapped", None, None)

    def _resolve_cusip(
        self, ticker: str, cik: int, name: str, gen: int, client: SecClient
    ) -> tuple[str | None, str | None, bool]:
        """`(cusip, source, cacheable)`; not cacheable when SEC failed on the way."""
        failed = False
        try:
            self._filings.refresh(cik, client)
        except (UpstreamUnavailable, ProviderError) as exc:
            log.info("SEC filings refresh for CIK %s failed (%s): using the stored list", cik, exc)
            failed = isinstance(exc, UpstreamUnavailable)
        with Session(self._engine) as session:
            rows = list(
                session.scalars(
                    select(SecFiling)
                    .where(SecFiling.cik == cik, SecFiling.primary_doc != "")
                    .order_by(SecFiling.filed.desc(), SecFiling.accession.desc())
                )
            )
        docs = [r for r in rows if filing_group(r.form) == "ownership"][:MAX_13G_DOCS]
        for filing in docs:
            url = DOC_URL.format(
                cik=cik,
                folder=filing.accession.replace("-", ""),
                doc=_raw_doc(filing.primary_doc),
            )
            try:
                body = client.get_bytes(url)
            except UpstreamUnavailable:
                failed = True
                continue
            except ProviderError:
                continue
            for cusip in extract_cusips(body):
                picked = self._pick(ticker, self._siblings(gen, cusip), hint=cusip)
                if picked is not None:
                    return picked[0], "ambiguous" if picked[1] else "13g", True
        picked = self._pick(ticker, self._by_name(gen, name))
        if picked is not None:
            return picked[0], "ambiguous" if picked[1] else "name", not failed
        if failed:
            raise UpstreamUnavailable("SEC EDGAR: could not look up the CUSIP")
        return None, None, True

    def _siblings(self, gen: int, cusip: str) -> list[tuple[str, str]]:
        """`(cusip, class title)` of the common-stock classes 13F lists under the issuer prefix
        of `cusip`, most held first."""
        with Session(self._engine) as session:
            rows = session.execute(
                select(F13Security.cusip, F13Security.title)
                .where(F13Security.gen == gen, F13Security.cusip.like(cusip[:6] + "%"))
                .order_by(F13Security.holders.desc(), F13Security.cusip)
            ).all()
        return [(str(c), str(t)) for c, t in rows if is_common_class(t)]

    def _by_name(self, gen: int, name: str) -> list[tuple[str, str]]:
        wanted = normalize_name(name)
        if not wanted:
            return []
        first = wanted.split()[0]
        with Session(self._engine) as session:
            rows = session.execute(
                select(F13Security.cusip, F13Security.issuer, F13Security.title)
                .where(F13Security.gen == gen, func.upper(F13Security.issuer).like(first + "%"))
                .order_by(F13Security.holders.desc(), F13Security.cusip)
            ).all()
        return [
            (str(c), str(t))
            for c, issuer, t in rows
            if normalize_name(issuer) == wanted and is_common_class(t)
        ]

    def _pick(
        self, ticker: str, cands: list[tuple[str, str]], hint: str | None = None
    ) -> tuple[str, bool] | None:
        """`(cusip, ambiguous)` among the candidate classes, or None when there are none. With
        several classes the ticker's class suffix (`BRK-B` -> B) is matched against the class
        titles (`CL B`); when that does not leave exactly one, the answer is flagged ambiguous
        (the 13G's own CUSIP, else the most held class)."""
        if not cands:
            return None
        if len(cands) == 1:
            return cands[0][0], False
        letter = ticker.rsplit("-", 1)[1] if "-" in ticker else None
        if letter and len(letter) == 1:
            fits = [c for c, t in cands if title_class(t) == letter]
            if len(fits) == 1:
                return fits[0], False
        if hint is not None and any(c == hint for c, _ in cands):
            return hint, True
        return cands[0][0], True


def _stamp(value: Any) -> datetime | None:
    try:
        return utc(datetime.fromisoformat(value)) if isinstance(value, str) else None
    except ValueError:
        return None


def _holder_json(row: F13Holder, name: str, has_prev: bool) -> dict[str, Any]:
    change = row.shares - row.prev_shares
    if not has_prev or change == 0:
        status = "unchanged"
    elif row.prev_shares <= 0:
        status = "new"
    else:
        status = "added" if change > 0 else "reduced"
    return {
        "cik": row.filer_cik,
        "name": name,
        "shares": row.shares,
        "value": row.value,
        "prev_shares": row.prev_shares,
        "change": change if has_prev else 0.0,
        "change_pct": change / row.prev_shares * 100 if has_prev and row.prev_shares > 0 else None,
        "status": status,
    }


__all__ = ["HoldersService"]
