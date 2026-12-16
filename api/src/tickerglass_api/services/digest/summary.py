"""The optional AI summary on top of a digest (docs/digest.md): 2-4 sentences written by the
server's AI backend from the digest text. Any failure means "no summary", never a failed digest."""

import logging
import threading
from collections.abc import Callable

from ...ai.base import AiError, ChatStream
from ...ai.config import AiRuntime
from ...settings import Settings

log = logging.getLogger(__name__)

TIMEOUT_S = 60.0
MAX_CHARS = 700
PROMPT = (
    "You write the opening of a daily market digest for one investor. Summarise the digest "
    "below in 2 to 4 plain sentences: what moved, what matters today. Use only the facts given; "
    "no advice, no markdown, no greeting."
)

CloudAllowed = Callable[[str, int], bool]


def summarize(
    runtime: AiRuntime,
    settings: Settings,
    owner_id: str,
    digest_text: str,
    *,
    cloud_allowed: CloudAllowed,
    timeout_s: float = TIMEOUT_S,
) -> str | None:
    """Blocking (a worker thread). None when AI is off, rate limited, slow or failing."""
    backend = runtime.backend
    if backend is None:
        return None
    try:
        models = backend.list_models()
        chat_models = [m for m in models if m.name == runtime.default_model] or models
        if not chat_models:
            return None
        info = chat_models[0]
        if info.cloud and not cloud_allowed(owner_id, settings.ai_cloud_rate_per_min):
            log.info("digest AI summary skipped: cloud rate limit")
            return None
        messages = [
            {"role": "system", "content": PROMPT},
            {"role": "user", "content": digest_text},
        ]
        stream: ChatStream = backend.open_chat(info.name, messages, None, None)
    except AiError as exc:
        log.warning("digest AI summary failed: %s", exc)
        return None
    except Exception:
        log.exception("digest AI summary failed")
        return None
    timer = threading.Timer(timeout_s, stream.abort)
    timer.daemon = True
    timer.start()
    parts: list[str] = []
    try:
        for event in stream:
            if event.get("t") == "delta":
                parts.append(str(event.get("text", "")))
            if sum(len(p) for p in parts) > 4 * MAX_CHARS:
                break
    except AiError as exc:
        log.warning("digest AI summary failed: %s", exc)
        return None
    except Exception:
        log.exception("digest AI summary failed")
        return None
    finally:
        timer.cancel()
        stream.abort()
    text = " ".join("".join(parts).split())
    if not text:
        return None
    return text if len(text) <= MAX_CHARS else text[: MAX_CHARS - 1].rstrip() + "…"
