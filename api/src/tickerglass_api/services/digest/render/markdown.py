"""Markdown: tables for Mattermost, lists for Gotify."""

import re
from collections.abc import Callable

from .common import (
    EMPTY,
    Content,
    Group,
    dot,
    fit,
    full,
    heading,
    more,
    price,
    short,
    signed,
)

MAX_TEXT = 4000
_SPECIAL = re.compile(r"([\\`*_\[\]<>|#~])")
_LIST_START = re.compile(r"^(\d+)([.)])")


def escape(text: str) -> str:
    """Literal text. A zero-width space after `@` keeps `@all` in a name from notifying."""
    text = _SPECIAL.sub(r"\\\1", text)
    return _LIST_START.sub(r"\1\\\2", text).replace("@", "@\u200b")


def _names(group: Group) -> str:
    rest = more(group)
    names = ", ".join([escape(short(r)) for r in group["rows"]] + ([rest] if rest else []))
    return f"**{escape(group['label'])}:** {names}" if group.get("label") else names


def _lines(group: Group) -> list[str]:
    return [
        f"- **{escape(r['lead'])}** {escape(r['text'])}"
        if r.get("lead")
        else f"- {escape(r['text'])}"
        for r in group["rows"]
    ]


def _tables(group: Group) -> str:
    kind, rows = group["kind"], group["rows"]
    if kind == "names":
        return _names(group)
    out: list[str] = []
    label = group.get("label")
    if kind == "lines":
        out += [f"**{escape(label)}**", ""] if label else []
        out += _lines(group)
    elif kind == "stats":
        out += ["| Breadth | |", "|:--|--:|"]
        out += [f"| {escape(r['label'])} | {escape(r['value'])} |" for r in rows]
    elif rows:
        out += [f"| {escape(label or 'Symbol')} | Move | Price |", "|:--|--:|--:|"]
        for r in rows:
            out.append(
                f"| {dot(r['pct'])} {escape(full(r))} | {signed(r['pct'])} "
                f"| {price(r.get('price'))} |"
            )
    rest = more(group)
    if rest:
        out += ["", rest]
    return "\n".join(out)


def _lists(group: Group) -> str:
    kind = group["kind"]
    if kind == "names":
        return _names(group)
    out = [f"**{escape(group['label'])}**", ""] if group.get("label") else []
    if kind == "lines":
        out += _lines(group)
    elif kind == "stats":
        out += [f"- {escape(r['label'])}: **{escape(r['value'])}**" for r in group["rows"]]
    else:
        for r in group["rows"]:
            cost = "" if r.get("cls") == "index" else price(r.get("price"))
            tail = f" · {cost}" if cost else ""
            out.append(f"- {dot(r['pct'])} {escape(short(r))} **{signed(r['pct'])}**{tail}")
    rest = more(group)
    if rest:
        out += ["", rest]
    return "\n".join(out)


def _compose(content: Content, group: Callable[[Group], str], *, head: bool) -> str:
    blocks = [f"#### {escape(heading(content))}"] if head else []
    if content.get("headline"):
        blocks.append(f"**{escape(content['headline'])}**")
    if content.get("summary"):
        blocks.append(escape(content["summary"]))
    for section in content["sections"]:
        blocks.append(f"##### {escape(section['title'])}")
        blocks += [group(g) for g in section["groups"]]
        if section.get("note"):
            blocks.append(f"*{escape(section['note'])}*")
    if not content["sections"] and not content.get("summary"):
        blocks.append(EMPTY)
    return "\n\n".join(blocks)


def render_mattermost(content: Content) -> str:
    return fit(content, lambda c: _compose(c, _tables, head=True), MAX_TEXT, len)[0]


def render_gotify(content: Content) -> tuple[str, str]:
    """(title, markdown message)."""
    body = fit(content, lambda c: _compose(c, _lists, head=False), MAX_TEXT, len)[0]
    return heading(content), body
