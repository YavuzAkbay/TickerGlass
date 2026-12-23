"""Plain text: the stored body, the text part of the email, and the push channels."""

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

MAX_BODY = 3500
#: ntfy turns a message over 4096 bytes into an attachment.
MAX_PUSH_BYTES = 3900


def group_lines(group: Group, dots: bool) -> list[str]:
    rows, kind = group["rows"], group["kind"]
    label, rest = group.get("label"), more(group)
    if kind == "names":
        names = ", ".join([short(r) for r in rows] + ([rest] if rest else []))
        return [f"{label}: {names}" if label else names]
    lines = [label] if label else []
    for r in rows:
        if kind == "moves":
            cost = price(r.get("price"))
            line = f"{short(r) if dots else full(r)} {signed(r['pct'])}"
            if cost and r.get("cls") != "index":
                line += f" · {cost}"
            lines.append(f"{dot(r['pct'])} {line}" if dots else line)
        elif kind == "stats":
            lines.append(f"{r['label']}: {r['value']}")
        else:
            lines.append(f"{r['lead']} {r['text']}" if r.get("lead") else r["text"])
    if rest:
        lines.append(rest)
    return lines


def _compose(content: Content, *, head: bool, dots: bool) -> str:
    blocks = [heading(content)] if head else []
    blocks += [content[k] for k in ("headline", "summary") if content.get(k)]
    for section in content["sections"]:
        lines = [section["title"]]
        for i, group in enumerate(section["groups"]):
            # A blank line keeps labelled groups of rows apart.
            if i and group["kind"] != "names":
                lines.append("")
            lines += group_lines(group, dots)
        if section.get("note"):
            lines.append(section["note"])
        blocks.append("\n".join(lines))
    if not content["sections"] and not content.get("summary"):
        blocks.append(EMPTY)
    return "\n\n".join(blocks)


def render_text(content: Content) -> tuple[str, Content]:
    """The body with its heading, and the content cut to what is in it."""
    return fit(content, lambda c: _compose(c, head=True, dots=False), MAX_BODY, len)


def render_push(content: Content) -> tuple[str, str]:
    """(title, message) without any markup, for channels that may show it raw."""
    body, _ = fit(
        content,
        lambda c: _compose(c, head=False, dots=True),
        MAX_PUSH_BYTES,
        lambda text: len(text.encode()),
    )
    return heading(content), body
