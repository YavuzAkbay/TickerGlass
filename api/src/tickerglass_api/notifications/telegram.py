"""Telegram Bot API transport (stdlib `urllib`)."""

import http.client
import json
import urllib.error
import urllib.request
from typing import Any

from . import DeliveryError

TIMEOUT_S = 10.0
MAX_TEXT = 4096


class BadMarkup(DeliveryError):
    """Telegram could not parse the message's markup."""


def send(
    token: str,
    chat_id: str,
    text: str,
    *,
    parse_mode: str | None = None,
    timeout: float = TIMEOUT_S,
) -> None:
    """`sendMessage`, as plain text unless `parse_mode` is given (then `BadMarkup` is possible).

    429 honors `retry_after`; other 4xx (except 408) are permanent.

    Errors never include the URL (it contains the bot token).
    """
    payload = {"chat_id": chat_id, "text": text[:MAX_TEXT], "disable_web_page_preview": True}
    if parse_mode:
        payload["parse_mode"] = parse_mode
    req = urllib.request.Request(
        f"https://api.telegram.org/bot{token}/sendMessage",
        data=json.dumps(payload).encode(),
        headers={"Content-Type": "application/json"},
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            resp.read()
    except urllib.error.HTTPError as exc:
        description, retry_after = _error_body(exc)
        message = f"Telegram HTTP {exc.code}" + (f": {description}" if description else "")
        if exc.code == 429:
            raise DeliveryError(message, retry_after=retry_after) from None
        if parse_mode and exc.code == 400 and "can't parse entities" in description:
            raise BadMarkup(message, retryable=False) from None
        permanent = 400 <= exc.code < 500 and exc.code != 408
        raise DeliveryError(message, retryable=not permanent) from None
    except (urllib.error.URLError, OSError) as exc:
        raise DeliveryError(f"{type(exc).__name__}: {exc}") from None
    except (http.client.HTTPException, ValueError):
        # A malformed token: the exception text would contain it.
        raise DeliveryError("Telegram request failed", retryable=False) from None


class BadToken(DeliveryError):
    """Telegram does not know this bot token."""


def _call(token: str, method: str, params: dict[str, Any], timeout: float) -> Any:
    """The `result` of a Bot API call. The token must already have the token shape."""
    req = urllib.request.Request(
        f"https://api.telegram.org/bot{token}/{method}",
        data=json.dumps(params).encode(),
        headers={"Content-Type": "application/json"},
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            data = json.loads(resp.read())
    except urllib.error.HTTPError as exc:
        if exc.code in (401, 404):
            raise BadToken("Telegram does not accept this bot token") from None
        if exc.code == 409:
            raise DeliveryError(
                "This bot sends its messages to another service (a webhook is set), so its "
                "chats cannot be listed. Enter the chat ID by hand, or use another bot"
            ) from None
        raise DeliveryError(f"Telegram answered with error {exc.code}. Try again later") from None
    except (urllib.error.URLError, http.client.HTTPException, OSError, ValueError):
        raise DeliveryError("Could not reach Telegram. Check your connection") from None
    if not isinstance(data, dict) or data.get("ok") is not True:
        raise DeliveryError("Telegram sent an unexpected answer")
    return data.get("result")


def _chat_title(chat: dict[str, Any]) -> str:
    title = chat.get("title") or " ".join(
        str(chat[k]) for k in ("first_name", "last_name") if chat.get(k)
    )
    if title:
        return str(title)
    return f"@{chat['username']}" if chat.get("username") else str(chat["id"])


def find_chats(
    token: str, *, timeout: float = TIMEOUT_S
) -> tuple[str | None, list[dict[str, str]]]:
    """(the bot's user name, the chats that recently reached it, newest first)."""
    me = _call(token, "getMe", {}, timeout)
    updates = _call(token, "getUpdates", {"limit": 100}, timeout)
    chats: dict[str, dict[str, str]] = {}
    for update in reversed(updates if isinstance(updates, list) else []):
        if not isinstance(update, dict):
            continue
        for kind in ("message", "edited_message", "channel_post", "my_chat_member"):
            event = update.get(kind)
            chat = event.get("chat") if isinstance(event, dict) else None
            if not isinstance(chat, dict) or not isinstance(chat.get("id"), int):
                continue
            chat_id = str(chat["id"])
            if chat_id not in chats:
                chats[chat_id] = {
                    "id": chat_id,
                    "title": _chat_title(chat),
                    "type": str(chat.get("type", "")),
                }
    name = me.get("username") if isinstance(me, dict) else None
    return (name if isinstance(name, str) else None), list(chats.values())


def _error_body(exc: urllib.error.HTTPError) -> tuple[str, float | None]:
    try:
        data = json.loads(exc.read())
    except (OSError, ValueError):
        return "", None
    if not isinstance(data, dict):
        return "", None
    params = data.get("parameters")
    raw = params.get("retry_after") if isinstance(params, dict) else None
    retry_after = float(raw) if isinstance(raw, int | float) and not isinstance(raw, bool) else None
    desc = data.get("description")
    return (desc if isinstance(desc, str) else ""), retry_after
