"""Mattermost transport (docs/design/notify-channels.md): POST to an incoming-webhook URL.

`MATTERMOST_WEBHOOK_URL` is the secret (the hook id is in its path); it is never logged or
returned. `MATTERMOST_CHANNEL` optionally overrides the hook's default channel (`town-square`,
or `@user` for a direct message). Self-hosted servers are usually on a LAN, so private
addresses are allowed for the operator's env (`channel_allow_private` for one set in the app).
"""

import json

from ..settings import Settings
from . import DeliveryError, webhook
from .channel_config import channel_allow_private

TIMEOUT_S = 10.0
#: Mattermost's default post limit is 16383 characters.
MAX_TEXT = 4000


def build_payload(settings: Settings, title: str, body: str) -> dict[str, str]:
    return _payload(settings, f"**{title}**\n{body}"[:MAX_TEXT])


def _payload(settings: Settings, text: str) -> dict[str, str]:
    payload = {"text": text}
    if settings.mattermost_channel:
        payload["channel"] = settings.mattermost_channel
    return payload


def send(settings: Settings, title: str, body: str, *, timeout: float = TIMEOUT_S) -> None:
    _post(settings, build_payload(settings, title, body), timeout)


def send_markdown(settings: Settings, text: str, *, timeout: float = TIMEOUT_S) -> None:
    """A message that is markdown already."""
    _post(settings, _payload(settings, text), timeout)


def _post(settings: Settings, payload: dict[str, str], timeout: float) -> None:
    if not settings.mattermost_webhook_url:
        raise DeliveryError("not configured", retryable=False)
    webhook.post(
        settings.mattermost_webhook_url.strip(),
        json.dumps(payload).encode(),
        "application/json",
        timeout=timeout,
        allow_private=channel_allow_private(settings, "mattermost"),
    )
