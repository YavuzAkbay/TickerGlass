"""Slack: Block Kit for an incoming webhook, plus the text shown in notifications."""

from typing import Any

from .common import (
    EMPTY,
    Content,
    Group,
    fit,
    heading,
    more,
    move_columns,
    short,
    stat_columns,
)

#: Slack refuses a section text over 3000 characters.
MAX_SECTION = 3000
MAX_HEADER = 150
WIDTH = 36


def escape(text: str) -> str:
    return text.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")


def _group(group: Group) -> str:
    rows, kind = group["rows"], group["kind"]
    label, rest = group.get("label"), more(group)
    if kind == "names":
        names = escape(", ".join([short(r) for r in rows] + ([rest] if rest else [])))
        return f"{escape(label)}: {names}" if label else names
    out = [f"_{escape(label)}_"] if label else []
    if kind == "lines":
        for r in rows:
            lead = f"*{escape(r['lead'])}* " if r.get("lead") else ""
            out.append(f"• {lead}{escape(r['text'])}")
    elif rows:
        columns = move_columns if kind == "moves" else stat_columns
        # A backtick in a name could close the code block.
        table = "\n".join(columns(rows, WIDTH)).replace("`", "'")
        out.append(f"```{escape(table)}```")
    if rest:
        out.append(rest)
    return "\n".join(out)


def _section(text: str) -> dict[str, Any]:
    return {"type": "section", "text": {"type": "mrkdwn", "text": text}}


def _compose(content: Content) -> list[dict[str, Any]]:
    blocks: list[dict[str, Any]] = [
        {
            "type": "header",
            "text": {"type": "plain_text", "text": heading(content)[:MAX_HEADER], "emoji": True},
        }
    ]
    if content.get("headline"):
        blocks.append(_section(f"*{escape(content['headline'])}*"))
    if content.get("summary"):
        blocks.append(_section(escape(content["summary"])))
    for section in content["sections"]:
        lines = [f"*{escape(section['title'])}*", *map(_group, section["groups"])]
        if section.get("note"):
            lines.append(f"_{escape(section['note'])}_")
        blocks += [{"type": "divider"}, _section("\n".join(lines))]
    if not content["sections"] and not content.get("summary"):
        blocks.append(_section(EMPTY))
    return blocks


def _longest(blocks: list[dict[str, Any]]) -> int:
    return max(len(b["text"]["text"]) for b in blocks if "text" in b)


def render_slack(content: Content) -> tuple[str, list[dict[str, Any]]]:
    """(fallback text, blocks)."""
    # Each section has its own limit, so one long section never costs another its rows.
    fitted = dict(content)
    fitted["sections"] = [
        s
        for section in content["sections"]
        for s in fit(
            {**content, "headline": None, "summary": None, "sections": [section]},
            _compose,
            MAX_SECTION,
            _longest,
        )[1]["sections"]
    ]
    blocks = _compose(fitted)
    text = heading(content)
    if content.get("headline"):
        text += f": {content['headline']}"
    return escape(text), blocks
