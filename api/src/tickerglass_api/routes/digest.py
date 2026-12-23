"""Daily digest API (docs/digest.md): preferences, history, preview and send-now. The scheduled
sending lives in `services/digest/job.py`."""

import logging
from datetime import date, datetime
from typing import Annotated, Any

from fastapi import APIRouter, HTTPException, Query, Request, Response
from pydantic import Field
from sqlalchemy import select

from .. import models as m
from ..deps import OwnedSessionDep, SettingsDep, UserDep
from ..notifications import DeliveryError, channel_configured, webhook, webhook_allow_private
from ..ratelimit import SlidingWindowLimiter
from ..services.digest.job import DigestJob, ManualSend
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
    #: Structured content (services/digest/build.py); null for older digests.
    content: dict[str, Any] | None = None
    sections: dict[str, int]
    status: str
    #: Per channel: pending | sent | failed.
    deliveries: list[dict[str, str | None]] = Field(default_factory=list)


class PreviewOut(ApiModel):
    edition: Edition
    day: str
    subject: str
    body: str
    #: Structured content (services/digest/build.py); null for older digests.
    content: dict[str, Any] | None = None
    sections: dict[str, int]
    #: The AI summary is on in the preferences but is only added when the digest is sent.
    ai_skipped: bool = False


class ManualSendOut(ApiModel):
    """A "send now" waiting for the AI summary; the digest is in the history once `sent`."""

    edition: Edition
    day: str
    #: writing | sent | failed
    status: str
    #: The summary made it into the digest (only meaningful once `sent`).
    summary: bool


class ScheduleOut(ApiModel):
    """When each edition is sent next, whether or not the user switched it on."""

    #: IANA zone of the pre-open time (`SCREENER_TZ`).
    time_zone: str
    preopen_at: str
    #: Start of the next nightly screener run; the close digest follows when that has finished.
    #: Null when no run is scheduled (the job is off): then no close digest is sent either.
    close_after: str | None
    #: That run is going on now: the close digest comes when it is done.
    close_running: bool


def _iso(at: datetime) -> str:
    return at.isoformat().replace("+00:00", "Z")


def _manual_out(entry: ManualSend) -> ManualSendOut:
    return ManualSendOut(
        edition=entry.edition,
        day=entry.day.isoformat(),
        status=entry.state,
        summary=entry.summary,
    )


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
        content=row.content,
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


@router.get("/schedule", response_model=ScheduleOut, response_model_by_alias=True)
def schedule(request: Request, who: UserDep, session: OwnedSessionDep) -> ScheduleOut:
    job = _job(request)
    prefs = load_prefs(session)
    screener = getattr(request.app.state.market_stack, "screener", None)
    if screener is not None and not (screener.enabled and screener.supported):
        screener = None
    return ScheduleOut(
        time_zone=job.zone().key,
        preopen_at=_iso(job.next_preopen_at(prefs.preopen_time, who.id)),
        close_after=_iso(screener.next_run_at()) if screener is not None else None,
        close_running=job.close_running(),
    )


def _refuse_while_updating(job: DigestJob, edition: Edition, day: date) -> None:
    progress = job.prices_updating(edition, day)
    if progress is None:
        return
    done, total, left = progress
    wait = f", about {left} min left" if left is not None else ""
    raise HTTPException(
        409,
        f"Prices are being updated for the new session ({done} of {total} symbols{wait}). "
        "A digest made now would miss most of your symbols. Try again when it is done.",
    )


@router.post("/preview", response_model=PreviewOut, response_model_by_alias=True)
def preview(
    request: Request, who: UserDep, session: OwnedSessionDep, edition: EditionQuery
) -> PreviewOut:
    """Build the digest now from the saved preferences; nothing is sent or stored."""
    job = _job(request)
    day = job.default_day(edition)
    _refuse_while_updating(job, edition, day)
    wait = _preview_limiter.retry_after(who.id, PREVIEW_PER_MIN)
    if wait > 0:
        raise HTTPException(429, "too many previews", headers={"Retry-After": str(int(wait) + 1)})
    prefs = load_prefs(session)
    # No AI call here: it is slow and (cloud) billed; the summary is added when sent.
    built, _ = job.compose(session, prefs, edition, day, owner_id=who.id, ai=False)
    return PreviewOut(
        edition=edition,
        day=day.isoformat(),
        subject=built.subject,
        body=built.body,
        content=built.content,
        sections=built.sections,
        ai_skipped=prefs.ai,
    )


@router.get("/send-now", response_model=ManualSendOut | None, response_model_by_alias=True)
def send_now_status(request: Request, who: UserDep) -> ManualSendOut | None:
    """The user's newest background send (AI summary on); null when there was none."""
    entry = _job(request).manual_send(who.id)
    return _manual_out(entry) if entry else None


@router.post("/send-now", response_model=DigestOut | ManualSendOut, response_model_by_alias=True)
def send_now(
    request: Request,
    who: UserDep,
    session: OwnedSessionDep,
    settings: SettingsDep,
    edition: EditionQuery,
    response: Response,
) -> DigestOut | ManualSendOut:
    """Build and send the digest now (stored; replaces that day's earlier one). One a minute.
    With the AI summary on it answers 202 and goes on in the background: poll `GET`."""
    prefs = load_prefs(session)
    usable = any(channel_configured(settings, c) for c in prefs.channels) or bool(prefs.webhook_url)
    if not usable:
        raise HTTPException(400, "choose a configured channel or a webhook first")
    job = _job(request)
    running = job.manual_send(who.id)
    if running is not None and running.state == "writing":
        raise HTTPException(409, "a digest is already waiting for its AI summary")
    day = job.default_day(edition)
    _refuse_while_updating(job, edition, day)
    wait = _send_limiter.retry_after(who.id, 1)
    if wait > 0:
        raise HTTPException(
            429, "one digest per minute", headers={"Retry-After": str(int(wait) + 1)}
        )
    if job.ai_ready(prefs):
        entry = job.send_in_background(who.id, prefs, edition, day)
        if entry is None:
            raise HTTPException(409, "a digest is already waiting for its AI summary")
        response.status_code = 202
        return _manual_out(entry)
    row = job.send_one(who.id, prefs, edition, day, replace=True)
    if row is None:  # a concurrent send won the insert
        raise HTTPException(409, "a digest for this day is being stored; try again")
    session.expire_all()
    stored = session.get(m.Digest, row.id)
    assert stored is not None
    return _out(session, stored)
