"""Telegram: HTML parse mode, with columns in `<pre>` narrow enough not to wrap on a phone."""

from html import escape as _escape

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

#: Telegram counts 4096 after parsing the markup; counting the markup too is on the safe side.
MAX_TEXT = 4096
WIDTH = 32


def escape(text: str) -> str:
    return _escape(text, quote=False)


def _group(group: Group) -> str:
    rows, kind = group["rows"], group["kind"]
    label, rest = group.get("label"), more(group)
    if kind == "names":
        names = escape(", ".join([short(r) for r in rows] + ([rest] if rest else [])))
        return f"{escape(label)}: {names}" if label else names
    out = [f"<i>{escape(label)}</i>"] if label else []
    if kind == "lines":
        for r in rows:
            lead = f"<b>{escape(r['lead'])}</b> " if r.get("lead") else ""
            out.append(f"• {lead}{escape(r['text'])}")
    elif rows:
        columns = move_columns if kind == "moves" else stat_columns
        out.append(f"<pre>{escape(chr(10).join(columns(rows, WIDTH)))}</pre>")
    if rest:
        out.append(rest)
    return "\n".join(out)


def _compose(content: Content) -> str:
    head = f"<b>{escape(heading(content))}</b>"
    if content.get("headline"):
        head += f"\n{escape(content['headline'])}"
    blocks = [head]
    if content.get("summary"):
        blocks.append(f"<blockquote>{escape(content['summary'])}</blockquote>")
    for section in content["sections"]:
        lines = [f"<b>{escape(section['title'])}</b>", *map(_group, section["groups"])]
        if section.get("note"):
            lines.append(f"<i>{escape(section['note'])}</i>")
        blocks.append("\n".join(lines))
    if not content["sections"] and not content.get("summary"):
        blocks.append(EMPTY)
    return "\n\n".join(blocks)


def render_telegram(content: Content) -> str:
    return fit(content, _compose, MAX_TEXT, len)[0]
