"""Digest layouts, one per kind of channel (docs/digest.md).

Pure functions from the stored `content` (made by `..build`) to what a transport sends. Every
layout gets its size limit by dropping whole rows (`common.fit`), so markup is never cut.
"""

from .email import render_email
from .facts import render_facts
from .markdown import render_gotify, render_mattermost
from .slack import render_slack
from .telegram import render_telegram
from .text import render_push, render_text

__all__ = [
    "render_email",
    "render_facts",
    "render_gotify",
    "render_mattermost",
    "render_push",
    "render_slack",
    "render_telegram",
    "render_text",
]
