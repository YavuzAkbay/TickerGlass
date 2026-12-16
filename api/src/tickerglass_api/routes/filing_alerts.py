"""New-filing alerts (docs/sec.md): one per user and symbol, evaluated by `FilingAlertJob`.
camelCase on the wire, like the price alerts."""

from datetime import datetime
from typing import Annotated, Any

from fastapi import APIRouter, HTTPException, Response
from pydantic import AfterValidator, Field
from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session
from starlette.concurrency import run_in_threadpool

from .. import models as m
from ..deps import FilingsDep, OwnedSessionDep, SettingsDep
from ..services.sec.base import sec_ticker
from ..services.sec.submissions import GROUPS
from ..userdata import alerts as al
from ..userdata import schemas as s
from ._symbol import SymbolParam
from .alerts import _check_webhook

router = APIRouter(prefix="/filing-alerts", tags=["filing-alerts"])

MAX_FILING_ALERTS = al.MAX_FILING_ALERTS

Group = al.FilingGroup


def _unique(groups: list[Group]) -> list[Group]:
    return list(dict.fromkeys(groups))


def _unique_opt(groups: list[Group] | None) -> list[Group] | None:
    return None if groups is None else _unique(groups)


class FilingAlertIn(al.AlertModel):
    groups: Annotated[
        list[Group], Field(min_length=1, max_length=len(GROUPS)), AfterValidator(_unique)
    ]
    notify: al.AlertNotify = Field(default_factory=al.AlertNotify)
    active: bool | None = None


class FilingAlertOut(al.AlertModel):
    id: str
    symbol: str
    groups: list[str]
    notify: al.AlertNotify
    active: bool
    created_at: datetime
    updated_at: datetime


class FilingAlertList(al.AlertModel):
    alerts: list[FilingAlertOut]


def _out(row: m.FilingAlert) -> FilingAlertOut:
    return FilingAlertOut(
        id=row.id,
        symbol=row.symbol,
        groups=list(row.groups),
        notify=al.AlertNotify.model_validate(row.notify),
        active=row.active,
        created_at=al.utc(row.created_at),
        updated_at=al.utc(row.updated_at),
    )


def apply_changes(
    row: m.FilingAlert,
    groups: list[Group] | None,
    notify: dict[str, Any] | None,
    active: bool | None,
    t: datetime,
) -> None:
    """Update an alert. Watching restarts from `t` (no backfill) when it is switched on again
    or when groups it did not cover before are added."""
    restart = False
    if groups is not None:
        restart = not set(groups) <= set(row.groups)
        row.groups = list(groups)
    if notify is not None:
        row.notify = notify
    if active is not None:
        restart = restart or (active and not row.active)
        row.active = active
    if restart:
        row.since = row.cursor = t
    row.updated_at = t


def _mine(session: Session, symbol: str) -> m.FilingAlert | None:
    return session.scalar(
        select(m.FilingAlert).where(m.FilingAlert.symbol == symbol.strip().upper())
    )


@router.get("", response_model=FilingAlertList)
def list_filing_alerts(session: OwnedSessionDep) -> FilingAlertList:
    rows = session.scalars(
        select(m.FilingAlert).order_by(m.FilingAlert.created_at, m.FilingAlert.id)
    )
    return FilingAlertList(alerts=[_out(r) for r in rows])


@router.put("/{symbol}", response_model=FilingAlertOut)
async def put_filing_alert(
    symbol: SymbolParam,
    body: FilingAlertIn,
    session: OwnedSessionDep,
    settings: SettingsDep,
    filings: FilingsDep,
) -> FilingAlertOut:
    """Create or update the alert of `symbol`. Creating needs a US-listed symbol SEC knows
    (422 otherwise) and starts watching from now on, with no backfill."""
    _check_webhook(settings, body.notify)
    upper = symbol.strip().upper()
    row = _mine(session, upper)
    t = s.now()
    if row is None:
        if sec_ticker(upper) is None:
            raise HTTPException(422, "filing alerts need a US-listed symbol")
        count = session.scalar(select(func.count()).select_from(m.FilingAlert)) or 0
        if count >= MAX_FILING_ALERTS:
            raise HTTPException(422, f"at most {MAX_FILING_ALERTS} filing alerts")
        status, hit = await run_in_threadpool(filings.resolve, upper)
        if status == "not_configured":
            raise HTTPException(422, "the server has no SEC contact configured")
        if hit is None:
            raise HTTPException(422, "SEC has no filings for this symbol")
        row = m.FilingAlert(
            id=s.new_id(),
            symbol=upper,
            cik=hit[0],
            groups=list(body.groups),
            notify=al.dump_notify(body.notify),
            active=True if body.active is None else body.active,
            since=t,
            cursor=t,
            created_at=t,
            updated_at=t,
        )
        session.add(row)
    else:
        apply_changes(row, body.groups, al.dump_notify(body.notify), body.active, t)
    try:
        session.commit()
    except IntegrityError:
        session.rollback()
        raise HTTPException(409, "the alert was changed at the same time, try again") from None
    return _out(row)


class FilingAlertPatch(al.AlertModel):
    groups: Annotated[
        list[Group] | None, Field(min_length=1, max_length=len(GROUPS)), AfterValidator(_unique_opt)
    ] = None
    notify: al.AlertNotify | None = None
    active: bool | None = None


@router.patch("/{symbol}", response_model=FilingAlertOut)
def patch_filing_alert(
    symbol: SymbolParam, body: FilingAlertPatch, session: OwnedSessionDep, settings: SettingsDep
) -> FilingAlertOut:
    """Change some fields of an existing alert (404 when there is none)."""
    row = _mine(session, symbol)
    if row is None:
        raise HTTPException(404, "no filing alert for this symbol")
    if body.notify is not None:
        _check_webhook(settings, body.notify)
    apply_changes(
        row,
        body.groups,
        al.dump_notify(body.notify) if body.notify is not None else None,
        body.active,
        s.now(),
    )
    session.commit()
    return _out(row)


@router.delete("/{symbol}", status_code=204)
def delete_filing_alert(symbol: SymbolParam, session: OwnedSessionDep) -> Response:
    row = _mine(session, symbol)
    if row is None:
        raise HTTPException(404, "no filing alert for this symbol")
    session.delete(row)
    session.commit()
    return Response(status_code=204)
