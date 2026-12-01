"""Slack transport (docs/design/notify-channels.md): POST to an incoming-webhook URL.

`SLACK_WEBHOOK_URL` is the secret (the token is in its path); it is never logged or returned.
Slack renders `mrkdwn`, where `&`, `<` and `>` are control characters, so they are escaped.
"""

import json

from ..settings import Settings
from . import DeliveryError, webhook

TIMEOUT_S = 10.0
#: Slack truncates long text itself; stay well under its 40k limit.
MAX_TEXT = 3000


def escape(text: str) -> str:
    """The three characters Slack requires escaped in message text."""
    return text.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")


def build_text(title: str, body: str) -> str:
    # Cut before escaping: truncating after could split an entity such as `&amp;`.
    room = max(MAX_TEXT - len(title) - 3, 0)
    return f"*{escape(title)}*\n{escape(body[:room])}"


def send(settings: Settings, title: str, body: str, *, timeout: float = TIMEOUT_S) -> None:
    if not settings.slack_webhook_url:
        raise DeliveryError("not configured", retryable=False)
    payload = {"text": build_text(title, body)}
    webhook.post(
        settings.slack_webhook_url.strip(),
        json.dumps(payload).encode(),
        "application/json",
        timeout=timeout,
        allow_private=True,
    )
