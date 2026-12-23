"""Saved Ask AI conversations (docs/design/roadmap-v4.md D6a): the server keeps only a slim
copy of the panel's messages, whatever the client sends."""

from typing import Any

#: Message keys that are kept; everything else (images, changes, changesUndone, screenerSpec,
#: alertForm, ...) is dropped.
KEEP_KEYS = (
    "id",
    "role",
    "text",
    "content",
    "context",
    "thinking",
    "status",
    "error",
    "model",
    "stats",
    "toolCalls",
    "toolName",
    "ok",
)
CONTEXT_KEYS = ("label", "tokens", "trimmed", "images")
MAX_THINKING_CHARS = 20_000


def slim_message(msg: dict[str, Any]) -> dict[str, Any]:
    out = {k: msg[k] for k in KEEP_KEYS if k in msg}
    ctx = out.get("context")
    if isinstance(ctx, dict):
        slim = {k: ctx[k] for k in CONTEXT_KEYS if k in ctx}
        imgs = slim.get("images")
        if isinstance(imgs, list):  # a count only, never the pictures
            slim["images"] = len(imgs)
        out["context"] = slim
    elif "context" in out:
        del out["context"]
    thinking = out.get("thinking")
    if isinstance(thinking, str) and len(thinking) > MAX_THINKING_CHARS:
        out["thinking"] = thinking[:MAX_THINKING_CHARS]
    return out


def slim_messages(messages: list[dict[str, Any]]) -> list[dict[str, Any]]:
    return [slim_message(m) for m in messages]
