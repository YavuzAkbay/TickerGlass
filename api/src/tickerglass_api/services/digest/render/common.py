"""What the digest layouts share: number formats, short names, columns and the size limit."""

import copy
import unicodedata
from collections.abc import Callable
from typing import Any, TypeVar

Content = dict[str, Any]
Row = dict[str, Any]
Group = dict[str, Any]

T = TypeVar("T")

EMPTY = "Nothing to report."
UP, DOWN, FLAT = "🟢", "🔴", "⚪"


def signed(pct: float) -> str:
    return f"{pct:+.2f}%"


def dot(pct: float) -> str:
    """The marker that agrees with the rounded number shown next to it."""
    shown = round(pct, 2)
    return UP if shown > 0 else DOWN if shown < 0 else FLAT


def price(value: float | None) -> str:
    """No currency sign: snapshots do not say the currency (some futures are in cents)."""
    if value is None:
        return ""
    size = abs(value)
    if size >= 10_000:
        return f"{value:,.0f}"
    if size >= 1:
        return f"{value:,.2f}"
    return f"{value:.4f}" if size >= 0.01 else f"{value:.3g}"


def short(row: Row) -> str:
    """How chat names a symbol: `Bitcoin` and `Soybeans`, but `AAPL`."""
    if row.get("cls") in ("crypto", "commodities", "index") and row.get("name"):
        return str(row["name"])
    return str(row["symbol"])


def full(row: Row) -> str:
    """`Alphabet (GOOGL)`, or the bare symbol when its name is not known."""
    name = row.get("name")
    return f"{name} ({row['symbol']})" if name else str(row["symbol"])


def more(group: Group) -> str | None:
    hidden = int(group["total"]) - len(group["rows"])
    return f"… {hidden} more" if hidden > 0 else None


def heading(content: Content) -> str:
    return f"{content['title']} · {content['date']}"


def _width(text: str) -> int:
    """Cells in a monospace font; emoji and CJK take two."""
    return sum(
        0 if unicodedata.combining(c) else 2 if unicodedata.east_asian_width(c) in "WF" else 1
        for c in text
    )


def _pad(text: str, width: int) -> str:
    """Cut to `width` cells with an ellipsis, or filled up to it."""
    if _width(text) > width:
        while text and _width(text) > width - 1:
            text = text[:-1]
        text = text.rstrip() + "…"
    return text + " " * (width - _width(text))


def move_columns(rows: list[Row], width: int) -> list[str]:
    """Aligned `dot name move price` lines of at most `width` cells."""
    pcts = [signed(r["pct"]) for r in rows]
    # An index is shown by name, and its fund's price is not the index level.
    prices = ["" if r.get("cls") == "index" else price(r.get("price")) for r in rows]
    pct_w = max(map(len, pcts), default=0)
    price_w = max(map(len, prices), default=0)
    room = width - 3 - 1 - pct_w - (price_w + 1 if price_w else 0)
    name_w = max(4, min(room, max((_width(short(r)) for r in rows), default=0)))
    out = []
    for row, pct, cost in zip(rows, pcts, prices, strict=True):
        line = f"{dot(row['pct'])} {_pad(short(row), name_w)} {pct:>{pct_w}}"
        out.append(f"{line} {cost:>{price_w}}".rstrip() if price_w else line)
    return out


def stat_columns(rows: list[Row], width: int) -> list[str]:
    value_w = max((len(r["value"]) for r in rows), default=0)
    label_w = min(width - value_w - 1, max((_width(r["label"]) for r in rows), default=0))
    return [f"{_pad(r['label'], label_w)} {r['value']:>{value_w}}" for r in rows]


def _drop_row(content: Content) -> bool:
    """Drop the least important row of the longest group (the smallest move, else the last)."""
    groups = [g for s in content["sections"] for g in s["groups"] if g["rows"]]
    if not groups:
        return False
    group = max(groups, key=lambda g: sum(len(str(v)) for r in g["rows"] for v in r.values()))
    rows = group["rows"]
    if group["kind"] == "moves":
        rows.remove(min(rows, key=lambda r: abs(r["pct"])))
    else:
        rows.pop()
    return True


def fit(
    content: Content,
    render: Callable[[Content], T],
    limit: int,
    size: Callable[[T], int],
) -> tuple[T, Content]:
    """`render`ed content of at most `limit`, and the content that made it in."""
    content = copy.deepcopy(content)
    while True:
        out = render(content)
        if size(out) <= limit:
            return out, content
        if _drop_row(content):
            continue
        if content.get("summary"):
            content["summary"] = None
        elif content["sections"]:
            content["sections"].pop()
        else:
            return out, content
