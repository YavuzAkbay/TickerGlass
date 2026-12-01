"""Mattermost transport (docs/design/notify-channels.md): POST to an incoming-webhook URL.

`MATTERMOST_WEBHOOK_URL` is the secret (the hook id is in its path); it is never logged or
returned. `MATTERMOST_CHANNEL` optionally overrides the hook's default channel (`town-square`,
or `@user` for a direct message). Self-hosted servers are usually on a LAN, so private
addresses are allowed (the URL comes from the operator's env).
"""

import json

from ..settings import Settings
from . import DeliveryError, webhook

TIMEOUT_S = 10.0
#: Mattermost's default post limit is 16383 characters.
MAX_TEXT = 4000


def build_payload(settings: Settings, title: str, body: str) -> dict[str, str]:
    payload = {"text": f"**{title}**\n{body}"[:MAX_TEXT]}
    if settings.mattermost_channel:
        payload["channel"] = settings.mattermost_channel
    return payload


def send(settings: Settings, title: str, body: str, *, timeout: float = TIMEOUT_S) -> None:
    if not settings.mattermost_webhook_url:
        raise DeliveryError("not configured", retryable=False)
    webhook.post(
        settings.mattermost_webhook_url.strip(),
        json.dumps(build_payload(settings, title, body)).encode(),
        "application/json",
        timeout=timeout,
        allow_private=True,
    )
