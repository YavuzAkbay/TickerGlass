"""Daily digest API (docs/digest.md): preferences, history, preview and send-now. The scheduled
sending lives in `services/digest/job.py`."""

import logging
from typing import Annotated, Any

from fastapi import APIRouter, HTTPException, Query, Request
from pydantic import Field
from sqlalchemy import select

from .. import models as m
from ..deps import OwnedSessionDep, SettingsDep, UserDep
from ..notifications import DeliveryError, channel_configured, webhook, webhook_allow_private
from ..ratelimit import SlidingWindowLimiter
from ..services.digest.job import DigestJob
from ..services.digest.prefs import DigestPrefs, Edition, load_prefs, save_prefs
from ..userdata.schemas import ApiModel, aware

log = logging.getLogger(__name__)
router = APIRouter(prefix="/digest", tags=["digest"])

EditionQuery = Annotated[Edition, Query()]
#: Send now: one per minute per user.
_send_limiter = SlidingWindowLimiter()
#: Preview: a light limit (it reads a lot).
_preview_limiter = SlidingWindowLimiter()
PREVIEW_PER_MIN = 6


class DigestOut(ApiModel):
    id: int
    edition: str
    day: str
    created_at: str
    subject: str
    body: str
    sections: dict[str, int]
    status: str
    #: Per channel: pending | sent | failed.
    deliveries: list[dict[str, str | None]] = Field(default_factory=list)


class PreviewOut(ApiModel):
    edition: Edition
    day: str
    subject: str
    body: str
    sections: dict[str, int]
    #: The AI summary is on in the preferences but is only added when the digest is sent.
    ai_skipped: bool = False


def _job(request: Request) -> DigestJob:
    job: DigestJob = request.app.state.digest
    return job


def _out(session: Any, row: m.Digest) -> DigestOut:
    dels = session.scalars(
        select(m.AlertDelivery)
        .where(m.AlertDelivery.digest_id == row.id)
        .order_by(m.AlertDelivery.id)
    )
    return DigestOut(
        id=row.id,
        edition=row.edition,
        day=row.day.isoformat(),
        created_at=aware(row.created_at).isoformat().replace("+00:00", "Z"),
        subject=row.subject,
        body=row.body,
        sections=dict(row.sections or {}),
        status=row.status,
        deliveries=[
            {"channel": d.channel, "status": d.status, "error": d.last_error} for d in dels
        ],
    )


@router.get("/prefs", response_model=DigestPrefs, response_model_by_alias=True)
def get_prefs(session: OwnedSessionDep) -> DigestPrefs:
    return load_prefs(session)


@router.put("/prefs", response_model=DigestPrefs, response_model_by_alias=True)
def put_prefs(session: OwnedSessionDep, settings: SettingsDep, body: DigestPrefs) -> DigestPrefs:
    if body.webhook_url:
        # Same guard as every user-supplied webhook: public hosts only (unless the operator
        # allows private ones), re-checked and pinned at send time.
        try:
            webhook.check_url(body.webhook_url, webhook_allow_private(settings, body.webhook_url))
        except DeliveryError as exc:
            raise HTTPException(422, f"webhookUrl: {exc}") from None
    save_prefs(session, body)
    session.commit()
    return body


@router.get("/history", response_model=list[DigestOut], response_model_by_alias=True)
def history(
    session: OwnedSessionDep, limit: Annotated[int, Query(ge=1, le=60)] = 20
) -> list[DigestOut]:
    rows = session.scalars(
        select(m.Digest).order_by(m.Digest.created_at.desc(), m.Digest.id.desc()).limit(limit)
    )
    return [_out(session, r) for r in rows]


@router.post("/preview", response_model=PreviewOut, response_model_by_alias=True)
def preview(
    request: Request, who: UserDep, session: OwnedSessionDep, edition: EditionQuery
) -> PreviewOut:
    """Build the digest now from the saved preferences; nothing is sent or stored."""
    wait = _preview_limiter.retry_after(who.id, PREVIEW_PER_MIN)
    if wait > 0:
        raise HTTPException(429, "too many previews", headers={"Retry-After": str(int(wait) + 1)})
    job = _job(request)
    prefs = load_prefs(session)
    day = job.default_day(edition)
    # No AI call here: it is slow and (cloud) billed; the summary is added when sent.
    built, _ = job.compose(session, prefs, edition, day, owner_id=who.id, ai=False)
    return PreviewOut(
        edition=edition,
        day=day.isoformat(),
        subject=built.subject,
        body=built.body,
        sections=built.sections,
        ai_skipped=prefs.ai,
    )


@router.post("/send-now", response_model=DigestOut, response_model_by_alias=True)
def send_now(
    request: Request,
    who: UserDep,
    session: OwnedSessionDep,
    settings: SettingsDep,
    edition: EditionQuery,
) -> DigestOut:
    """Build and send the digest now (stored; replaces that day's earlier one). One a minute."""
    prefs = load_prefs(session)
    usable = any(channel_configured(settings, c) for c in prefs.channels) or bool(prefs.webhook_url)
    if not usable:
        raise HTTPException(400, "choose a configured channel or a webhook first")
    wait = _send_limiter.retry_after(who.id, 1)
    if wait > 0:
        raise HTTPException(
            429, "one digest per minute", headers={"Retry-After": str(int(wait) + 1)}
        )
    job = _job(request)
    day = job.default_day(edition)
    row = job.send_one(who.id, prefs, edition, day, replace=True)
    if row is None:  # a concurrent send won the insert
        raise HTTPException(409, "a digest for this day is being stored; try again")
    session.expire_all()
    stored = session.get(m.Digest, row.id)
    assert stored is not None
    return _out(session, stored)
