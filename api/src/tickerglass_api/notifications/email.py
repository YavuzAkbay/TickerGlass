"""Email transport (stdlib `smtplib`)."""

import smtplib
import socket
import ssl
from email.message import EmailMessage
from email.utils import formataddr, parseaddr

from ..settings import Settings
from . import DeliveryError, smtp_recipients, webhook
from .channel_config import channel_allow_private

TIMEOUT_S = 10.0


class _CheckedSMTP(smtplib.SMTP):
    """Connects only to a public address of the host (app-entered server, open instance)."""

    def _get_socket(self, host: str, port: int, timeout: float) -> socket.socket:
        return webhook.connect_checked(host, port, timeout, allow_private=False)


class _CheckedSMTPSSL(smtplib.SMTP_SSL):
    """The same; the certificate is still verified against the host name."""

    def _get_socket(self, host: str, port: int, timeout: float) -> socket.socket:
        sock = webhook.connect_checked(host, port, timeout, allow_private=False)
        return self.context.wrap_socket(sock, server_hostname=host)


def _sender(address: str, name: str | None) -> str:
    """`address` with a display name, unless it has its own."""
    shown, plain = parseaddr(address)
    return formataddr((name, plain)) if name and plain and not shown else address


def send(
    settings: Settings,
    subject: str,
    body: str,
    *,
    html: str | None = None,
    from_name: str | None = None,
    timeout: float = TIMEOUT_S,
) -> None:
    """Plain-text mail (with an HTML version when given) via `SMTP_HOST` honoring `SMTP_TLS`;
    raises `DeliveryError`."""
    if not settings.smtp_host or not settings.smtp_from:
        raise DeliveryError("not configured", retryable=False)
    msg = EmailMessage()
    msg["Subject"] = " ".join(subject.split())
    msg["From"] = _sender(settings.smtp_from, from_name)
    msg["To"] = ", ".join(smtp_recipients(settings))
    msg.set_content(body)
    if html is not None:
        msg.add_alternative(html, subtype="html")
    checked = not channel_allow_private(settings, "email")
    try:
        if settings.smtp_tls == "ssl":
            smtp_ssl = _CheckedSMTPSSL if checked else smtplib.SMTP_SSL
            smtp: smtplib.SMTP = smtp_ssl(
                settings.smtp_host,
                settings.smtp_port,
                timeout=timeout,
                context=ssl.create_default_context(),
            )
        else:
            plain = _CheckedSMTP if checked else smtplib.SMTP
            smtp = plain(settings.smtp_host, settings.smtp_port, timeout=timeout)
        with smtp:
            if settings.smtp_tls == "starttls":
                smtp.starttls(context=ssl.create_default_context())
            if settings.smtp_user:
                smtp.login(settings.smtp_user, settings.smtp_password or "")
            smtp.send_message(msg)
    except smtplib.SMTPResponseException as exc:
        # 5xx replies (auth, rejected recipients, ...) will not improve on retry.
        raise DeliveryError(
            f"SMTP {exc.smtp_code}: {_text(exc.smtp_error)}", retryable=exc.smtp_code < 500
        ) from None
    except smtplib.SMTPRecipientsRefused as exc:
        raise DeliveryError(
            f"recipients refused: {sorted(exc.recipients)}", retryable=False
        ) from None
    except (smtplib.SMTPException, OSError) as exc:
        raise DeliveryError(f"{type(exc).__name__}: {exc}") from None
    except UnicodeError:
        # The exception text would quote a character of the password.
        raise DeliveryError(
            "the user name, password or an address has characters the server cannot accept",
            retryable=False,
        ) from None


def _text(value: bytes | str) -> str:
    return value.decode(errors="replace") if isinstance(value, bytes) else value
