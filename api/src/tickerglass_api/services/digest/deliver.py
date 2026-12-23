"""Storing a digest and queueing its deliveries (docs/digest.md).

Deliveries are `alert_deliveries` rows with `digest_id` set (and no log entry), so they use the
alert outbox: the same transports, retry schedule and metrics.
"""

import logging
from datetime import date, datetime

from sqlalchemy import delete, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from ... import models as m
from ...notifications import DeliveryError, channel_configured, webhook, webhook_allow_private
from ...notifications.dispatcher import Dispatcher
from ...settings import Settings
from .build import BuiltDigest
from .gather import previous_cursor
from .prefs import DigestPrefs, Edition

log = logging.getLogger(__name__)

#: Newest digests kept per user.
KEEP = 60


def _wanted(prefs: DigestPrefs) -> list[tuple[str, str | None]]:
    out: list[tuple[str, str | None]] = [(c, None) for c in prefs.channels]
    if prefs.webhook_url:
        out.append(("webhook", prefs.webhook_url))
    return out


def settled(session: Session, edition: Edition, day: date, *, partial: bool) -> bool:
    """A scheduled pass has nothing to do for this (edition, day): it is stored already, and is
    not a partial digest that a complete run may still replace."""
    row = session.scalar(select(m.Digest).where(m.Digest.edition == edition, m.Digest.day == day))
    if row is None:
        return False
    return not row.partial or partial or _any_sent(session, row.id)


def store_digest(
    session: Session,
    settings: Settings,
    dispatcher: Dispatcher | None,
    *,
    owner_id: str,
    prefs: DigestPrefs,
    edition: Edition,
    day: date,
    built: BuiltDigest,
    cursor: int,
    now: datetime,
    replace: bool = False,
    partial: bool = False,
) -> m.Digest | None:
    """Store `built` and queue it to the user's channels in the caller's owner-scoped session.

    None when this (edition, day) exists already and `replace` is false (a restart or a re-run:
    nothing is sent twice). `replace` (send now) rewrites the day's row and sends again and
    always sends, even an empty digest. A scheduled run stores an empty digest as `empty` and
    queues nothing. `partial` marks a digest built from a partial screener run: a later complete
    run of the day replaces it while none of its deliveries has been sent.
    """
    manual = replace
    row = session.scalar(select(m.Digest).where(m.Digest.edition == edition, m.Digest.day == day))
    if row is not None and not replace:
        if settled(session, edition, day, partial=partial):
            return None
        replace = True
    if row is None:
        row = m.Digest(owner_id=owner_id, edition=edition, day=day)
        session.add(row)
    else:
        session.execute(delete(m.AlertDelivery).where(m.AlertDelivery.digest_id == row.id))
    row.created_at, row.subject, row.body = now, built.subject, built.body
    row.sections, row.alert_cursor = dict(built.sections), cursor
    row.content = built.content
    row.partial = partial
    row.status = "nochannel"
    try:
        session.flush()
    except IntegrityError:
        session.rollback()  # a concurrent run stored it first
        return None
    wanted = [] if (not manual and not built.sections) else _wanted(prefs)
    if not wanted and not manual and not built.sections:
        row.status = "empty"
    for channel, target in wanted:
        error: str | None = None
        if not channel_configured(settings, channel, target):
            error = "not configured"
        elif channel == "webhook" and target:
            try:
                webhook.check_url(target, webhook_allow_private(settings, target))
            except DeliveryError as exc:
                error = str(exc)
        session.add(
            m.AlertDelivery(
                digest_id=row.id,
                channel=channel,
                target=target,
                status="failed" if error else "pending",
                attempts=0,
                next_attempt_at=now,
                last_error=error,
            )
        )
        if error is None:
            row.status = "queued"
    # Only a digest that went out covers the alerts it listed; the others leave the cursor.
    previous = previous_cursor(session, edition, day) or 0
    covered = row.status == "queued" and prefs.sections.alerts
    row.alert_cursor = cursor if covered else previous
    _prune(session, owner_id)
    session.commit()
    if dispatcher is not None and row.status == "queued":
        dispatcher.wake()
    return row


def _any_sent(session: Session, digest_id: int) -> bool:
    return (
        session.scalar(
            select(m.AlertDelivery.id)
            .where(m.AlertDelivery.digest_id == digest_id, m.AlertDelivery.status == "sent")
            .limit(1)
        )
        is not None
    )


def _prune(session: Session, owner_id: str) -> None:
    ids = list(
        session.scalars(
            select(m.Digest.id)
            .order_by(m.Digest.created_at.desc(), m.Digest.id.desc())
            .offset(KEEP)
        )
    )
    if ids:
        session.execute(delete(m.AlertDelivery).where(m.AlertDelivery.digest_id.in_(ids)))
        session.execute(delete(m.Digest).where(m.Digest.id.in_(ids)))
