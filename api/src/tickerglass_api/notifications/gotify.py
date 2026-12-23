"""Gotify transport (docs/design/notify-channels.md): `POST <GOTIFY_URL>/message`.

The application token travels in the `X-Gotify-Key` header, never in the query string.
"""

import json
from typing import Any

from ..settings import Settings
from . import DeliveryError, webhook
from .channel_config import channel_allow_private

TIMEOUT_S = 10.0


def send(
    settings: Settings,
    title: str,
    body: str,
    *,
    markdown: bool = False,
    timeout: float = TIMEOUT_S,
) -> None:
    if not (settings.gotify_url and settings.gotify_token):
        raise DeliveryError("not configured", retryable=False)
    payload: dict[str, Any] = {
        "title": title,
        "message": body,
        "priority": settings.gotify_priority,
    }
    if markdown:
        payload["extras"] = {"client::display": {"contentType": "text/markdown"}}
    webhook.post(
        f"{settings.gotify_url.strip().rstrip('/')}/message",
        json.dumps(payload).encode(),
        "application/json",
        headers={"X-Gotify-Key": settings.gotify_token},
        timeout=timeout,
        allow_private=channel_allow_private(settings, "gotify"),
    )
