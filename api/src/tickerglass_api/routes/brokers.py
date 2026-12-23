"""Read-only broker sync connections of a portfolio (docs/design/roadmap-v4.md, D5c).

Credentials are validated by hand (the body field is untyped): the app's 422 handler echoes the
rejected input, which must never be a secret. They are sealed on arrival and never returned.
"""

import logging
import math
import re
from datetime import datetime, timedelta
from typing import Annotated, Any, Literal

from fastapi import APIRouter, HTTPException, Response
from pydantic import Field, StringConstraints
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from .. import models as m
from ..deps import BrokersDep, OwnedSessionDep
from ..ownership import owned_get
from ..services.brokers.base import BadCredentials, BrokerError, clean_text
from ..services.brokers.secretbox import SecretUnavailable
from ..services.brokers.sync import (
    NeedsCredentials,
    SyncBusy,
    SyncResult,
    secret_hint,
)
from ..userdata import portfolio as pf
from ..userdata import schemas as s

log = logging.getLogger("tickerglass.brokers")

router = APIRouter(prefix="/portfolios/{portfolio_id}/brokers", tags=["brokers"])

MAX_CONNECTIONS = 10
MANUAL_SYNC_GAP = timedelta(seconds=60)
DRY_RUN_GAP = timedelta(seconds=30)
NO_KEY = "Set BROKER_SECRET_KEY to store broker credentials"
_QUERY_ID = re.compile(r"^\d{1,32}$")
_MAX_SECRET = 512

Label = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=80)]


class BrokerConfig(pf.PfModel):
    paper: bool | None = None
    query_id: Annotated[str, StringConstraints(strip_whitespace=True, max_length=32)] | None = None


class BrokerConnectionIn(pf.PfModel):
    broker: Literal["alpaca", "ibkr"]
    label: Label
    config: BrokerConfig = Field(default_factory=BrokerConfig)
    #: Untyped on purpose (see the module docstring); `{keyId, secretKey}` or `{token}`.
    credentials: Any = Field(default=None, repr=False)
    auto_sync: bool = False


class BrokerConnectionPatch(pf.PfModel):
    label: Label | None = None
    auto_sync: bool | None = None
    config: BrokerConfig | None = None
    credentials: Any = Field(default=None, repr=False)


class SyncBody(pf.PfModel):
    dry_run: bool = False


class BrokerConnectionOut(pf.PfModel):
    id: str
    portfolio_id: str
    broker: Literal["alpaca", "ibkr"]
    label: str
    config: dict[str, Any]
    secret_hint: str | None
    auto_sync: bool
    last_sync_at: datetime | None
    last_status: Literal["ok", "error"] | None
    last_error: str | None
    last_result: SyncResult | None
    needs_credentials: bool
    created_at: datetime
    updated_at: datetime


class BrokerList(pf.PfModel):
    connections: list[BrokerConnectionOut]
    #: Hours between automatic syncs (`BROKER_SYNC_INTERVAL_HOURS`); 0 = auto sync is off.
    auto_sync_hours: int


def _portfolio(session: Session, portfolio_id: str) -> m.Portfolio:
    row = owned_get(session, m.Portfolio, portfolio_id)
    if row is None:
        raise HTTPException(404, f"portfolio not found: {portfolio_id}")
    return row


def _conn(session: Session, portfolio_id: str, cid: str) -> m.BrokerConnection:
    _portfolio(session, portfolio_id)
    row = owned_get(session, m.BrokerConnection, cid)
    if row is None or row.portfolio_id != portfolio_id:
        raise HTTPException(404, f"broker connection not found: {cid}")
    return row


def _out(row: m.BrokerConnection, brokers: BrokersDep) -> BrokerConnectionOut:
    try:
        brokers.box.open(row.secret_enc, row.id)
        needs = False
    except SecretUnavailable:
        needs = True
    result: SyncResult | None = None
    if row.last_result:
        try:
            result = SyncResult.model_validate(row.last_result)
        except ValueError:
            log.warning("broker connection %s has a malformed last result", row.id)
    return BrokerConnectionOut(
        id=row.id,
        portfolio_id=row.portfolio_id,
        broker=row.broker,  # type: ignore[arg-type]
        label=row.label,
        config=dict(row.config),
        secret_hint=row.secret_hint,
        auto_sync=row.auto_sync,
        last_sync_at=pf.utc(row.last_sync_at) if row.last_sync_at else None,
        last_status=row.last_status,  # type: ignore[arg-type]
        last_error=row.last_error,
        last_result=result,
        needs_credentials=needs,
        created_at=pf.utc(row.created_at),
        updated_at=pf.utc(row.updated_at),
    )


def _secret(value: Any, fields: tuple[str, ...]) -> dict[str, str]:
    """`credentials` as a dict of exactly `fields` (non-empty strings); else 422 without
    echoing anything."""
    if not isinstance(value, dict) or set(value) != set(fields):
        raise HTTPException(422, f"credentials must have exactly: {', '.join(fields)}")
    out: dict[str, str] = {}
    for name in fields:
        v = value[name]
        if not isinstance(v, str) or not v.strip() or len(v) > _MAX_SECRET:
            raise HTTPException(422, f"credentials.{name} must be a non-empty string")
        out[name] = v.strip()
    return out


def _config(broker: str, config: BrokerConfig, current: dict[str, Any] | None) -> dict[str, Any]:
    """The stored (non-secret) config of `broker` from the request's, over `current`."""
    base = current or {}
    if broker == "alpaca":
        return {"paper": bool(config.paper if config.paper is not None else base.get("paper"))}
    query = config.query_id if config.query_id is not None else base.get("queryId")
    if not isinstance(query, str) or not _QUERY_ID.fullmatch(query):
        raise HTTPException(422, "config.queryId must be the digits of the Flex query id")
    return {"queryId": query}


def _check_alpaca(brokers: BrokersDep, creds: dict[str, str], paper: bool) -> None:
    try:
        brokers.alpaca(creds["keyId"], creds["secretKey"], paper=paper).check()
    except BadCredentials:
        raise HTTPException(422, "Alpaca rejected the credentials") from None
    except BrokerError as exc:
        raise HTTPException(502, str(exc)) from None


@router.get("", response_model=BrokerList, response_model_by_alias=True)
def list_connections(
    session: OwnedSessionDep, brokers: BrokersDep, portfolio_id: str
) -> BrokerList:
    _portfolio(session, portfolio_id)
    rows = session.scalars(
        select(m.BrokerConnection)
        .where(m.BrokerConnection.portfolio_id == portfolio_id)
        .order_by(m.BrokerConnection.created_at, m.BrokerConnection.id)
    ).all()
    return BrokerList(
        connections=[_out(r, brokers) for r in rows],
        auto_sync_hours=math.ceil(brokers.settings.broker_sync_interval_hours),
    )


@router.post("", status_code=201, response_model=BrokerConnectionOut, response_model_by_alias=True)
def create_connection(
    session: OwnedSessionDep, brokers: BrokersDep, portfolio_id: str, body: BrokerConnectionIn
) -> BrokerConnectionOut:
    _portfolio(session, portfolio_id)
    count = session.scalar(
        select(func.count())
        .select_from(m.BrokerConnection)
        .where(m.BrokerConnection.portfolio_id == portfolio_id)
    )
    if (count or 0) >= MAX_CONNECTIONS:
        raise HTTPException(409, f"at most {MAX_CONNECTIONS} broker connections per portfolio")
    if brokers.box.ephemeral:
        raise HTTPException(503, NO_KEY)
    config = _config(body.broker, body.config, None)
    if body.broker == "alpaca":
        creds = _secret(body.credentials, ("keyId", "secretKey"))
        _check_alpaca(brokers, creds, bool(config["paper"]))
        hint = secret_hint(creds["keyId"])
    else:
        creds = _secret(body.credentials, ("token",))
        hint = secret_hint(creds["token"])
    t = s.now()
    cid = s.new_id()
    row = m.BrokerConnection(
        id=cid,
        portfolio_id=portfolio_id,
        broker=body.broker,
        label=body.label,
        config=config,
        secret_enc=brokers.box.seal(creds, cid),
        secret_hint=hint,
        auto_sync=body.auto_sync,
        created_at=t,
        updated_at=t,
    )
    session.add(row)
    session.commit()
    return _out(row, brokers)


@router.patch("/{cid}", response_model=BrokerConnectionOut, response_model_by_alias=True)
def update_connection(
    session: OwnedSessionDep,
    brokers: BrokersDep,
    portfolio_id: str,
    cid: str,
    body: BrokerConnectionPatch,
) -> BrokerConnectionOut:
    row = _conn(session, portfolio_id, cid)
    broker = row.broker
    if body.credentials is not None and brokers.box.ephemeral:
        raise HTTPException(503, NO_KEY)
    config = _config(broker, body.config, row.config) if body.config is not None else None
    new_creds: dict[str, str] | None = None
    if body.credentials is not None:
        new_creds = _secret(
            body.credentials, ("keyId", "secretKey") if broker == "alpaca" else ("token",)
        )
    if broker == "alpaca":
        paper = bool((config or row.config).get("paper"))
        paper_changed = config is not None and paper != bool(row.config.get("paper"))
        if new_creds is not None or paper_changed:
            creds = new_creds
            if creds is None:
                try:
                    stored = brokers.box.open(row.secret_enc, row.id)
                except SecretUnavailable:
                    raise HTTPException(409, "Re-enter credentials") from None
                creds = {
                    "keyId": str(stored.get("keyId", "")),
                    "secretKey": str(stored.get("secretKey", "")),
                }
            _check_alpaca(brokers, creds, paper)
        if paper_changed:
            row.cursor = None  # another account: start over (the importer dedupes)
    if body.label is not None:
        row.label = body.label
    if body.auto_sync is not None:
        row.auto_sync = body.auto_sync
    if config is not None:
        row.config = config
    if new_creds is not None:
        row.secret_enc = brokers.box.seal(new_creds, row.id)
        row.secret_hint = secret_hint(new_creds["keyId" if broker == "alpaca" else "token"])
        if broker == "alpaca":
            row.cursor = None  # possibly another account: read everything again (deduped)
        row.last_status = None
        row.last_error = None
    row.updated_at = s.now()
    session.commit()
    return _out(row, brokers)


@router.delete("/{cid}", status_code=204)
def delete_connection(
    session: OwnedSessionDep, brokers: BrokersDep, portfolio_id: str, cid: str
) -> Response:
    row = _conn(session, portfolio_id, cid)
    session.delete(row)
    session.commit()
    brokers.forget(cid)
    return Response(status_code=204)


@router.post("/{cid}/sync", response_model=SyncResult, response_model_by_alias=True)
def sync_now(
    session: OwnedSessionDep,
    brokers: BrokersDep,
    portfolio_id: str,
    cid: str,
    body: SyncBody | None = None,
) -> SyncResult:
    """A real sync at most once per 60 s, a preview (`dryRun`) once per 10 s. A request that
    fails because another sync runs or the credentials are bad does not use up the window."""
    row = _conn(session, portfolio_id, cid)
    dry_run = body.dry_run if body is not None else False
    gap = DRY_RUN_GAP if dry_run else MANUAL_SYNC_GAP
    previous = row.last_dry_at if dry_run else row.last_manual_at
    now = s.now()
    last = pf.utc(previous) if previous else None
    if last is not None and now - last < gap:
        wait = max(1, int((gap - (now - last)).total_seconds() + 0.999))
        raise HTTPException(
            429,
            f"Synced a moment ago; wait {wait} s before syncing again",
            headers={"Retry-After": str(wait)},
        )

    def mark(value: datetime | None) -> None:
        if dry_run:
            row.last_dry_at = value
        else:
            row.last_manual_at = value
        session.commit()

    mark(now)
    try:
        return brokers.sync_connection(session, row, dry_run=dry_run)
    except SyncBusy:
        mark(previous)
        raise HTTPException(409, "Sync already running") from None
    except NeedsCredentials:
        mark(previous)
        raise HTTPException(409, "Re-enter credentials") from None
    except BadCredentials as exc:
        mark(previous)
        raise HTTPException(502, clean_text(str(exc), 500)) from None
    except BrokerError as exc:
        raise HTTPException(502, clean_text(str(exc), 500)) from None
