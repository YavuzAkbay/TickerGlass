"""What the AI summary is written from: the digest as facts in words.

No tickers, prices or technical figures: a model given them reads them out, and the summary is
meant to be listened to.
"""

from .common import Content, Group, Row, heading

#: Movers named per group; the summary only has room for what stood out.
TOP = 3


def _move(row: Row) -> str:
    size = round(abs(row["pct"]), 1)
    name = row.get("name") or row["symbol"]
    if size == 0:
        return f"{name}: little changed"
    return f"{name}: {'up' if row['pct'] > 0 else 'down'} {size:g} percent"


def _group(section: Row, group: Group) -> list[str]:
    rows, kind = group["rows"], group["kind"]
    if kind == "moves":
        if section["key"] != "market":
            rows = sorted(rows, key=lambda r: -abs(r["pct"]))[:TOP]
        lines = [_move(r) for r in rows]
    elif kind == "stats":
        # Percentages of a universe and an oscillator say nothing to a listener.
        lines = [
            "{} of its stocks rose, {} fell".format(*r["value"].split(" / "))
            for r in rows
            if r["label"] == "Rising / falling"
        ]
    elif kind == "names":
        lines = [", ".join(str(r.get("name") or r["symbol"]) for r in rows[:TOP])]
    else:
        lines = [f"{r['lead']}: {r['text']}" if r.get("lead") else r["text"] for r in rows[:TOP]]
    return ([f"{group['label']}:"] if group.get("label") else []) + lines


def render_facts(content: Content) -> str:
    blocks = [heading(content)]
    for section in content["sections"]:
        lines = [f"{section['title']}:"]
        for group in section["groups"]:
            lines += _group(section, group)
        if section.get("note"):
            lines.append(section["note"])
        blocks.append("\n".join(lines))
    return "\n\n".join(blocks)
