"""Outbox dispatcher: delivers pending `alert_deliveries` rows (docs/alerts.md §4.2).

The database is the outbox, so pending deliveries survive a restart. Attempts happen at
+0 s, 10 s, 60 s, 5 min and 30 min (5 in total), then the delivery is `failed`.
"""

import asyncio
import contextlib
import json
import logging
from datetime import UTC, datetime, timedelta
from typing import TYPE_CHECKING, Any, Literal

from sqlalchemy import select
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.orm import Session, sessionmaker

from .. import models as m
from ..live import LiveHub
from ..ownership import owned_get, system_session
from ..services.digest import render
from ..settings import Settings
from . import (
    DeliveryError,
    apprise,
    channel_configured,
    effective_webhook_url,
    email,
    gotify,
    mattermost,
    ntfy,
    slack,
    telegram,
    webhook,
    webhook_allow_private,
    webhook_secret,
)
from .channel_config import channel_settings

if TYPE_CHECKING:
    from ..metrics import Metrics

log = logging.getLogger(__name__)

#: Delay before attempt 2, 3, 4, 5.
RETRY_DELAYS_S = (10.0, 60.0, 300.0, 1800.0)
MAX_ATTEMPTS = len(RETRY_DELAYS_S) + 1
BATCH = 50
IDLE_S = 5.0


def iso(dt: datetime) -> str:
    aware = dt.replace(tzinfo=UTC) if dt.tzinfo is None else dt.astimezone(UTC)
    return aware.isoformat().replace("+00:00", "Z")


def _now() -> datetime:
    return datetime.now(UTC)


#: Push channels sharing `send(settings, title, body)`; title/body are `email_content`.
PUSH_CHANNELS: dict[str, Any] = {
    "ntfy": ntfy,
    "gotify": gotify,
    "apprise": apprise,
    "slack": slack,
    "mattermost": mattermost,
}


class Dispatcher:
    def __init__(
        self,
        maker: sessionmaker[Session],
        settings: Settings,
        hub: LiveHub | None = None,
        metrics: "Metrics | None" = None,
    ) -> None:
        self._maker = maker
        self._settings = settings
        self._hub = hub
        #: Counts delivery outcomes (`tickerglass_notifications_deliveries_total`).
        self._metrics = metrics
        self._loop: asyncio.AbstractEventLoop | None = None
        self._event: asyncio.Event | None = None
        self._task: asyncio.Task[None] | None = None

    # -- lifecycle ----------------------------------------------------------

    def start(self) -> None:
        self._loop = asyncio.get_running_loop()
        self._event = asyncio.Event()
        self._task = asyncio.create_task(self._run(), name="alerts-dispatcher")

    async def stop(self) -> None:
        task, self._task = self._task, None
        if task is None:
            return
        task.cancel()
        with contextlib.suppress(asyncio.CancelledError):
            await task
        self._loop = None

    def wake(self) -> None:
        """Process due deliveries now. Safe from any thread."""
        loop, event = self._loop, self._event
        if loop is None or event is None or loop.is_closed():
            return
        with contextlib.suppress(RuntimeError):
            loop.call_soon_threadsafe(event.set)

    async def _run(self) -> None:
        assert self._event is not None
        while True:
            try:
                if await self.process_due() >= BATCH:
                    continue
            except asyncio.CancelledError:
                raise
            except Exception:
                log.exception("alert dispatcher pass failed")
            with contextlib.suppress(TimeoutError):
                await asyncio.wait_for(self._event.wait(), IDLE_S)
            self._event.clear()

    # -- one pass -----------------------------------------------------------

    async def process_due(self, now: datetime | None = None) -> int:
        """Attempt every due pending delivery (up to `BATCH`); returns how many were tried."""
        now = now or _now()
        tried = 0
        changed: dict[str, list[int]] = {}
        with system_session(self._maker) as session:
            rows = session.execute(
                select(m.AlertDelivery, m.AlertLog)
                .join(m.AlertLog, m.AlertLog.id == m.AlertDelivery.log_id)
                .where(m.AlertDelivery.status == "pending", m.AlertDelivery.next_attempt_at <= now)
                .order_by(m.AlertDelivery.next_attempt_at, m.AlertDelivery.id)
                .limit(BATCH)
            ).all()
            for delivery, entry in rows:
                raw = self._raw_webhook(session, entry)
                outcome: str
                try:
                    await asyncio.to_thread(
                        self._send, delivery.channel, delivery.target, entry, raw
                    )
                except DeliveryError as exc:
                    outcome = self._record_failure(delivery, exc, now)
                except Exception as exc:  # a transport bug must not wedge the outbox
                    log.exception("unexpected %s delivery error", delivery.channel)
                    outcome = self._record_failure(
                        delivery, DeliveryError(f"unexpected error: {type(exc).__name__}"), now
                    )
                else:
                    delivery.status, delivery.last_error = "sent", None
                    delivery.attempts += 1
                    outcome = "sent"
                if self._metrics is not None:
                    self._metrics.delivery(delivery.channel, outcome)
                tried += 1
                try:
                    session.commit()
                except SQLAlchemyError:
                    # The entry was pruned or cleared while we were sending.
                    session.rollback()
                    continue
                changed.setdefault(entry.owner_id, []).append(entry.id)
            tried += await self._process_digests(session, now, BATCH - len(rows))
        if self._hub is not None:
            for owner_id, ids in changed.items():
                self._hub.publish(
                    "alerts", {"type": "alerts.log", "ids": sorted(set(ids))}, owner_id=owner_id
                )
        return tried

    async def _process_digests(self, session: Session, now: datetime, room: int) -> int:
        """Attempt the due pending digest deliveries (same retry schedule as alerts)."""
        rows = session.execute(
            select(m.AlertDelivery, m.Digest)
            .join(m.Digest, m.Digest.id == m.AlertDelivery.digest_id)
            .where(m.AlertDelivery.status == "pending", m.AlertDelivery.next_attempt_at <= now)
            .order_by(m.AlertDelivery.next_attempt_at, m.AlertDelivery.id)
            .limit(max(room, 10))
        ).all()
        for delivery, digest in rows:
            outcome: str
            try:
                await asyncio.to_thread(
                    self._send_digest, delivery.channel, delivery.target, digest
                )
            except DeliveryError as exc:
                outcome = self._record_failure(delivery, exc, now)
            except Exception as exc:  # a transport bug must not wedge the outbox
                log.exception("unexpected %s digest delivery error", delivery.channel)
                outcome = self._record_failure(
                    delivery, DeliveryError(f"unexpected error: {type(exc).__name__}"), now
                )
            else:
                delivery.status, delivery.last_error = "sent", None
                delivery.attempts += 1
                outcome = "sent"
            if self._metrics is not None:
                self._metrics.delivery(delivery.channel, outcome)
            try:
                session.commit()
            except SQLAlchemyError:
                session.rollback()  # the digest was deleted while we were sending
        return len(rows)

    @staticmethod
    def _record_failure(
        delivery: m.AlertDelivery, exc: DeliveryError, now: datetime
    ) -> Literal["retry", "failed"]:
        """Returns what became of the delivery: `failed` for good, or `retry` later."""
        delivery.attempts += 1
        delivery.last_error = str(exc)[:500]
        if not exc.retryable or delivery.attempts >= MAX_ATTEMPTS:
            delivery.status = "failed"
            return "failed"
        delay = max(RETRY_DELAYS_S[delivery.attempts - 1], exc.retry_after or 0.0)
        delivery.next_attempt_at = now + timedelta(seconds=delay)
        return "retry"

    @staticmethod
    def _raw_webhook(session: Session, entry: m.AlertLog) -> bool:
        """`notify.webhookRaw` of the (still existing) alert; JSON envelope otherwise."""
        alert = (
            owned_get(session, m.Alert, entry.alert_id, owner_id=entry.owner_id)
            if entry.alert_id
            else None
        )
        return bool(alert and alert.notify.get("webhookRaw"))

    # -- transports ---------------------------------------------------------

    def _send(self, channel: str, target: str | None, entry: m.AlertLog, raw: bool) -> None:
        """Blocking; runs in a worker thread."""
        s = channel_settings(self._settings)  # one snapshot, with app-entered channels
        if channel == "webhook":
            url = effective_webhook_url(s, target)
            if url is None:
                raise DeliveryError("not configured", retryable=False)
            body, content_type = webhook_body(entry, raw)
            webhook.send(
                url,
                body,
                content_type,
                secret=webhook_secret(s, target),
                allow_private=webhook_allow_private(s, target),
            )
        elif channel == "telegram":
            if not (s.telegram_bot_token and s.telegram_chat_id):
                raise DeliveryError("not configured", retryable=False)
            telegram.send(s.telegram_bot_token, s.telegram_chat_id, entry.message)
        elif channel == "email":
            subject, text = email_content(entry)
            email.send(s, subject, text)
        elif channel in PUSH_CHANNELS:
            if not channel_configured(s, channel):
                raise DeliveryError("not configured", retryable=False)
            title, text = email_content(entry)
            PUSH_CHANNELS[channel].send(s, title, text)
        else:
            raise DeliveryError(f"unknown channel {channel!r}", retryable=False)

    def _send_digest(self, channel: str, target: str | None, digest: m.Digest) -> None:
        """Blocking; runs in a worker thread. `target` is the user's own webhook URL, which
        (unlike the operator's global one) always passes the SSRF guard."""
        s = channel_settings(self._settings)
        content = digest.content
        if channel == "webhook":
            url = effective_webhook_url(s, target)
            if url is None:
                raise DeliveryError("not configured", retryable=False)
            body = json.dumps(digest_envelope(digest)).encode()
            webhook.send(
                url,
                body,
                "application/json",
                secret=webhook_secret(s, target),
                allow_private=webhook_allow_private(s, target),
            )
        elif channel == "email":
            html = render.render_email(content, s.public_url) if content else None
            email.send(s, digest.subject, digest.body, html=html, from_name="TickerGlass")
        elif channel != "telegram" and channel not in PUSH_CHANNELS:
            raise DeliveryError(f"unknown channel {channel!r}", retryable=False)
        elif not channel_configured(s, channel):
            raise DeliveryError("not configured", retryable=False)
        elif channel == "telegram":
            _telegram_digest(s, digest, content)
        elif content is None:  # stored before digests had structured content
            PUSH_CHANNELS[channel].send(s, digest.subject, digest.body)
        elif channel == "slack":
            slack.send_blocks(s, *render.render_slack(content))
        elif channel == "mattermost":
            mattermost.send_markdown(s, render.render_mattermost(content))
        elif channel == "gotify":
            gotify.send(s, *render.render_gotify(content), markdown=True)
        else:
            PUSH_CHANNELS[channel].send(s, *render.render_push(content))


def _telegram_digest(s: Settings, digest: m.Digest, content: dict[str, Any] | None) -> None:
    assert s.telegram_bot_token and s.telegram_chat_id
    if content is not None:
        try:
            telegram.send(
                s.telegram_bot_token,
                s.telegram_chat_id,
                render.render_telegram(content),
                parse_mode="HTML",
            )
            return
        except telegram.BadMarkup:
            log.warning("Telegram refused the digest markup; sending plain text")
    telegram.send(s.telegram_bot_token, s.telegram_chat_id, digest.body)


def digest_envelope(digest: m.Digest) -> dict[str, Any]:
    return {
        "digest": {"edition": digest.edition, "day": digest.day.isoformat()},
        "subject": digest.subject,
        "message": digest.body,
        "createdAt": iso(digest.created_at),
        "headline": (digest.content or {}).get("headline"),
        "content": digest.content,
    }


def webhook_body(entry: m.AlertLog, raw: bool) -> tuple[bytes, str]:
    """(body, content type): the rendered message (JSON if it parses, else text) or the envelope."""
    if raw:
        try:
            json.loads(entry.message)
            content_type = "application/json"
        except ValueError:
            content_type = "text/plain; charset=utf-8"
        return entry.message.encode(), content_type
    envelope: dict[str, Any] = {
        "alert": {
            "id": entry.alert_id,
            "name": entry.alert_name,
            "symbol": entry.symbol,
            "interval": entry.interval,
        },
        "message": entry.message,
        "firedAt": iso(entry.fired_at),
        "barTime": entry.bar_time,
        "values": entry.values,
        "delayed": entry.delayed,
    }
    return json.dumps(envelope).encode(), "application/json"


def email_content(entry: m.AlertLog) -> tuple[str, str]:
    subject = f"TickerGlass alert: {entry.alert_name}"
    body = (
        f"{entry.message}\n\n"
        f"Symbol: {entry.symbol}\n"
        f"Interval: {entry.interval}\n"
        f"Bar time: {iso(datetime.fromtimestamp(entry.bar_time, UTC))}\n"
        f"Fired at: {iso(entry.fired_at)}\n"
    )
    return subject, body
