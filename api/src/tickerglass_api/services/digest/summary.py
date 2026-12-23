"""The optional AI summary on top of a digest (docs/digest.md): 2-4 sentences written by the
server's AI backend from the digest text. Any failure means "no summary", never a failed digest."""

import logging
import re
import threading
import time
from collections.abc import Callable

from ...ai.base import AiError, ChatStream
from ...ai.config import AiRuntime
from ...settings import Settings

log = logging.getLogger(__name__)

MAX_CHARS = 700
PROMPT = """You are the host of a short daily market briefing, talking to one investor. Your text \
is read aloud by a speech engine and also shown on top of an email.

Write one paragraph of 3 to 5 short sentences, 50 to 90 words.
- Open with the one thing that defined the day, not with the date or a greeting.
- Tell a story: what the market did, how broad the move was, what stood out on the watchlist, and \
last what comes next, if the facts say so.
- Use three or four figures at most. Leave the rest out: the full table is right below.
- Write for the ear: say names, never ticker symbols; round ("about 1.3 percent", "nearly five \
percent"); write "percent", not a sign; no brackets, lists, markdown, emoji or abbreviations a \
voice would stumble on.
- Warm and calm, like a good radio host. No hype, no jargon, no advice.
- Use only the facts given. Never invent a reason for a move, and never connect two facts as cause \
and effect."""

CloudAllowed = Callable[[str, int], bool]


def summarize(
    runtime: AiRuntime,
    settings: Settings,
    owner_id: str,
    digest_text: str,
    *,
    cloud_allowed: CloudAllowed,
    timeout_s: float | None = None,
) -> str | None:
    """Blocking (a worker thread), for up to `AI_TIMEOUT_S`: a local reasoning model can think
    for minutes. None when AI is off, rate limited, slower than that or failing."""
    deadline = time.monotonic() + (settings.ai_timeout_s if timeout_s is None else timeout_s)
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
    timed_out = threading.Event()

    def give_up() -> None:
        timed_out.set()
        stream.abort()

    timer = threading.Timer(max(deadline - time.monotonic(), 0.0), give_up)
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
    if timed_out.is_set():  # an aborted stream just ends: what came is half a summary
        log.warning("digest AI summary skipped: the model did not finish in time")
        return None
    return speakable("".join(parts)) or None


def speakable(text: str) -> str:
    """The model's text without what a voice would trip over, ending at a full sentence."""
    text = re.sub(r"[*_`#]+", "", text)
    text = re.sub(r"\s*%", " percent", text)
    text = re.sub(r"(?<![\w.])[+](?=\d)", "", text)
    text = " ".join(text.split())
    text = re.sub(r"\bS and P\b", "S&P", text)  # also read on screen; engines know it
    if len(text) <= MAX_CHARS:
        return text
    cut = text[:MAX_CHARS]
    ends = [m.end() for m in re.finditer(r"[.!?](?=\s)", cut)]
    return cut[: ends[-1]] if ends else cut[: MAX_CHARS - 1].rstrip() + "…"
