"""Keep the `auth_token` query parameter (the alerts service's legacy WebSocket credential) and
the desktop boot token (`/__desktop_boot?t=...`, desktop_guard.py) out of the logs: uvicorn logs
the full request path, WebSocket handshakes included."""

import logging
import re

_AUTH_TOKEN = re.compile(r"(?i)(\bauth_token=)[^&\s\"']*")
# The whole query of the boot request, whatever its keys look like (`%74` is `t` encoded).
_BOOT_TOKEN = re.compile(r"(/__desktop_boot\?)[^\s\"']*")
_REDACTED = r"\1[redacted]"

#: Loggers that print request URLs: `uvicorn.access` (HTTP) and `uvicorn.error` ("WebSocket
#: /ws?... [accepted]"). A logger's filters see only records logged on it, so list each.
_LOGGERS = ("uvicorn", "uvicorn.access", "uvicorn.error")


def redact(text: str) -> str:
    return _BOOT_TOKEN.sub(_REDACTED, _AUTH_TOKEN.sub(_REDACTED, text))


class RedactAuthToken(logging.Filter):
    def filter(self, record: logging.LogRecord) -> bool:
        # Redact the arguments in place when there are some: uvicorn's access formatter unpacks
        # `record.args` as a 5-tuple, so they must stay a tuple of the same shape.
        if isinstance(record.args, tuple) and record.args:
            args = tuple(redact(a) if isinstance(a, str) else a for a in record.args)
            if args != record.args:
                record.args = args
        try:
            message = record.getMessage()
        except Exception:  # noqa: BLE001 - a malformed log call is not ours to raise
            return True
        redacted = redact(message)
        if redacted != message:
            record.msg = redacted
            record.args = None
        return True


def install_log_redaction() -> None:
    """Idempotent; call at app creation and before `uvicorn.run`."""
    for name in _LOGGERS:
        logger = logging.getLogger(name)
        if not any(isinstance(f, RedactAuthToken) for f in logger.filters):
            logger.addFilter(RedactAuthToken())
