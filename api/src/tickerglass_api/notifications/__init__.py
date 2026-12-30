"""Alert notification delivery (docs/alerts.md §4): channel configuration helpers and the
error type the stdlib transports raise. The outbox itself lives in `dispatcher.py`."""

from urllib.parse import urlsplit

from ..settings import Settings
from .channel_config import channel_allow_private, channel_settings

CHANNELS = ("webhook", "telegram", "email", "ntfy", "gotify", "apprise", "slack", "mattermost")


class DeliveryError(Exception):
    """A failed send. `retryable=False` fails the delivery at once (permanent 4xx etc.)."""

    def __init__(self, message: str, *, retryable: bool = True, retry_after: float | None = None):
        super().__init__(message)
        self.retryable = retryable
        self.retry_after = retry_after


def effective_webhook_url(settings: Settings, per_alert: str | None) -> str | None:
    return per_alert or channel_settings(settings).alerts_webhook_url or None


def webhook_allow_private(settings: Settings, per_alert: str | None) -> bool:
    """May this webhook target a private/loopback address?

    Decision: the global `ALERTS_WEBHOOK_URL` is written by the operator (env/compose), who is
    trusted to point it at e.g. a LAN service or n8n container, so it bypasses the SSRF check.
    A global URL entered in the app follows `channel_allow_private`. A per-alert URL arrives
    over the unauthenticated API and is only allowed private destinations when the operator
    opted in with `ALERTS_WEBHOOK_ALLOW_PRIVATE`.
    """
    if per_alert:
        return settings.alerts_webhook_allow_private
    return channel_allow_private(settings, "webhook")


def webhook_secret(settings: Settings, per_alert: str | None) -> str | None:
    """The signing secret, for the operator's own URL only: signing what a user sends to a URL of
    theirs would give them messages the operator's receiver takes for genuine."""
    return None if per_alert else channel_settings(settings).alerts_webhook_secret


def webhook_configured(settings: Settings, per_alert: str | None = None) -> bool:
    return effective_webhook_url(settings, per_alert) is not None


def telegram_configured(settings: Settings) -> bool:
    return bool(settings.telegram_bot_token and settings.telegram_chat_id)


def email_configured(settings: Settings) -> bool:
    return bool(settings.smtp_host and settings.smtp_from and smtp_recipients(settings))


def ntfy_configured(settings: Settings) -> bool:
    return bool(settings.ntfy_url)


def gotify_configured(settings: Settings) -> bool:
    return bool(settings.gotify_url and settings.gotify_token)


def apprise_configured(settings: Settings) -> bool:
    return bool(settings.apprise_url)


def slack_configured(settings: Settings) -> bool:
    return bool(settings.slack_webhook_url)


def mattermost_configured(settings: Settings) -> bool:
    return bool(settings.mattermost_webhook_url)


def smtp_recipients(settings: Settings) -> list[str]:
    return [a.strip() for a in (settings.smtp_to or "").split(",") if a.strip()]


def channel_configured(
    settings: Settings, channel: str, per_alert_webhook: str | None = None
) -> bool:
    settings = channel_settings(settings)
    if channel == "webhook":
        return webhook_configured(settings, per_alert_webhook)
    if channel == "telegram":
        return telegram_configured(settings)
    if channel == "email":
        return email_configured(settings)
    if channel == "ntfy":
        return ntfy_configured(settings)
    if channel == "gotify":
        return gotify_configured(settings)
    if channel == "apprise":
        return apprise_configured(settings)
    if channel == "slack":
        return slack_configured(settings)
    if channel == "mattermost":
        return mattermost_configured(settings)
    return False


def mask_url(url: str | None) -> str | None:
    """`https://host/…`: paths and queries often carry the secret (Slack, Discord, ...)."""
    if not url:
        return None
    try:
        parts = urlsplit(url.strip())
    except ValueError:
        return "(invalid)"
    host = parts.netloc.rpartition("@")[2]
    if not parts.scheme or not host:
        return "(invalid)"
    return f"{parts.scheme}://{host}/…"


def mask_email(address: str) -> str:
    local, _, domain = address.partition("@")
    return f"{local[:1]}***@{domain}" if domain else "***"
