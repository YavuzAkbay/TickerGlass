"""The digest (docs/digest.md): a pure builder from gathered data to structured content.

`content` is JSON: sections of groups of rows, which `render/` lays out per channel. A group is
`moves`, `stats`, `names` or `lines`, and its `total` tells how many rows there were before the
caps ("… N more"). Sections without content are skipped.
"""

from dataclasses import dataclass, field
from datetime import date

from .prefs import Edition, Sections
from .render.common import Content, Group, Row, signed
from .render.text import render_text

TOP_MOVERS = 5
MAX_NAMES = 20
MAX_ALERT_LINES = 10
MAX_HOLDINGS = 15
MAX_MACRO = 10
EDITION_TITLE: dict[Edition, str] = {"close": "Market close", "preopen": "Before the open"}
#: The funds that stand for the indexes.
INDEX_NAMES = {"SPY": "S&P 500", "QQQ": "Nasdaq 100", "IWM": "Russell 2000"}
#: Label, asset classes and how many movers each way.
MOVER_GROUPS: tuple[tuple[str, tuple[str, ...], int], ...] = (
    ("Stocks and ETFs", ("stocks", "etfs"), TOP_MOVERS),
    ("Crypto", ("crypto",), 3),
    ("Commodities", ("commodities",), 3),
)


@dataclass(frozen=True)
class Move:
    symbol: str
    pct: float
    price: float | None = None


@dataclass(frozen=True)
class SymbolInfo:
    name: str | None
    #: stocks | etfs | crypto | commodities
    cls: str


@dataclass(frozen=True)
class BreadthLine:
    """S&P 500 breadth of one session (percent values; counts as stored)."""

    day: date
    above50: float | None
    above200: float | None
    adv: int
    dec: int
    highs: int
    lows: int
    mco: float | None


@dataclass
class DigestData:
    edition: Edition
    day: date
    breadth: BreadthLine | None = None
    indexes: list[Move] = field(default_factory=list)
    up: list[Move] = field(default_factory=list)
    down: list[Move] = field(default_factory=list)
    gaps: list[Move] = field(default_factory=list)
    highs: list[str] = field(default_factory=list)
    lows: list[str] = field(default_factory=list)
    #: Symbols reporting on `earnings_day`.
    earnings: list[str] = field(default_factory=list)
    earnings_day: date | None = None
    alert_total: int = 0
    alert_lines: list[str] = field(default_factory=list)
    holdings: list[Move] = field(default_factory=list)
    #: Economic releases on `macro_day`, one line each.
    macro: list[str] = field(default_factory=list)
    macro_day: date | None = None
    #: First and last New York date of the `macro` releases.
    macro_span: tuple[date, date] | None = None
    #: The BLS dates do not reach `macro_day`.
    macro_no_bls: bool = False
    summary: str | None = None
    #: The UTC day of the crypto moves when it is not the session the digest is about.
    crypto_day: date | None = None
    #: Names and asset classes; a symbol without one is shown as a bare stock ticker.
    info: dict[str, SymbolInfo] = field(default_factory=dict)


@dataclass
class BuiltDigest:
    subject: str
    body: str
    #: Section key -> entries shown, for the history list.
    sections: dict[str, int]
    #: What `render/` lays out for each channel.
    content: Content


def _capped(rows: list[Row], limit: int, kind: str, label: str | None = None) -> Group:
    """A group of at most `limit` rows that knows how many there were."""
    return {"label": label, "kind": kind, "rows": rows[:limit], "total": len(rows)}


def _row(data: DigestData, symbol: str) -> Row:
    info = data.info.get(symbol)
    return {
        "symbol": symbol,
        "name": info.name if info else None,
        "cls": info.cls if info else "stocks",
    }


def _moves(data: DigestData, moves: list[Move]) -> list[Row]:
    return [{**_row(data, mv.symbol), "price": mv.price, "pct": mv.pct} for mv in moves]


def _names(data: DigestData, symbols: list[str], label: str | None = None) -> Group:
    return _capped([_row(data, s) for s in symbols], MAX_NAMES, "names", label)


def _indexes(data: DigestData) -> list[Row]:
    return [
        {**row, "name": INDEX_NAMES.get(row["symbol"], row["name"]), "cls": "index"}
        for row in _moves(data, data.indexes)
    ]


def _breadth_rows(b: BreadthLine) -> list[Row]:
    rows = [("Rising / falling", f"{b.adv} / {b.dec}")]
    if b.above50 is not None:
        rows.append(("Above 50-day average", f"{b.above50:.0f}%"))
    if b.above200 is not None:
        rows.append(("Above 200-day average", f"{b.above200:.0f}%"))
    rows.append(("New highs / lows", f"{b.highs} / {b.lows}"))
    if b.mco is not None:
        rows.append(("McClellan oscillator", f"{b.mco:+.1f}"))
    return [{"label": label, "value": value} for label, value in rows]


def _crypto_note(data: DigestData, symbols: list[str]) -> str | None:
    if data.crypto_day is None or not any(_row(data, s)["cls"] == "crypto" for s in symbols):
        return None
    return f"Crypto is for {data.crypto_day:%a} {data.crypto_day.day} {data.crypto_day:%b} (UTC)"


def _mover_groups(data: DigestData) -> list[Group]:
    """Up then down per asset class, so crypto swings do not crowd out stocks."""
    up, down = _moves(data, data.up), _moves(data, data.down)
    groups: list[Group] = []
    for label, classes, top in MOVER_GROUPS:
        ups = [r for r in up if r["cls"] in classes]
        downs = [r for r in down if r["cls"] in classes]
        if ups or downs:
            if label == "Crypto" and data.crypto_day is not None:
                label = (
                    f"Crypto ({data.crypto_day:%a} {data.crypto_day.day} {data.crypto_day:%b}, UTC)"
                )
            group = _capped([*ups[:top], *downs[:top]], 2 * top, "moves", label)
            group["total"] = len(ups) + len(downs)
            groups.append(group)
    if data.gaps:
        groups.append(_capped(_moves(data, data.gaps), TOP_MOVERS, "moves", "Largest gaps"))
    return groups


def _macro_row(line: str) -> Row:
    when, sep, title = line.partition(" ET ")
    return {"lead": f"{when} ET", "text": title} if sep else {"lead": None, "text": line}


def _macro_title(data: DigestData, target: date) -> str:
    first, last = data.macro_span or (target, target)
    if first == last == target:
        when = "today" if data.edition == "preopen" else "next trading day"
        return f"Economic events {when} ({target:%a %d %b})"
    span = f"{first:%a %d %b}" if first == last else f"{first:%a %d %b} to {last:%a %d %b}"
    return f"Economic events ({span})"


def _section(key: str, title: str, groups: list[Group], note: str | None = None) -> Row:
    return {"key": key, "title": title, "note": note, "groups": groups}


def _sections(data: DigestData, on: Sections) -> list[Row]:
    out: list[Row] = []
    if on.market and (data.breadth is not None or data.indexes):
        groups: list[Group] = []
        if data.indexes:
            groups.append(_capped(_indexes(data), len(data.indexes), "moves"))
        if data.breadth is not None:
            rows = _breadth_rows(data.breadth)
            groups.append(_capped(rows, len(rows), "stats", "S&P 500 breadth"))
        out.append(_section("market", "Market", groups))
    if on.movers and (data.up or data.down or data.gaps):
        title = "Watchlist movers" if data.edition == "close" else "Watchlist, last session"
        out.append(_section("movers", title, _mover_groups(data)))
    if on.highs and (data.highs or data.lows):
        groups = [
            _names(data, symbols, f"{label} ({len(symbols)})")
            for label, symbols in (("New highs", data.highs), ("New lows", data.lows))
            if symbols
        ]
        out.append(
            _section(
                "highs",
                "52-week highs and lows",
                groups,
                _crypto_note(data, [*data.highs, *data.lows]),
            )
        )
    if on.macro and data.macro and data.macro_day is not None:
        note = "BLS dates (jobs, CPI) are not available yet" if data.macro_no_bls else None
        lines = _capped([_macro_row(line) for line in data.macro], MAX_MACRO, "lines")
        out.append(_section("macro", _macro_title(data, data.macro_day), [lines], note))
    if on.earnings and data.earnings and data.earnings_day is not None:
        when = "today" if data.edition == "preopen" else "next trading day"
        out.append(
            _section(
                "earnings",
                f"Earnings {when} ({data.earnings_day:%a %d %b})",
                [_names(data, data.earnings)],
                "Dates may be estimates",
            )
        )
    if on.alerts and data.alert_total:
        rows = [{"lead": None, "text": line} for line in data.alert_lines]
        lines = _capped(rows, MAX_ALERT_LINES, "lines")
        lines["total"] = max(data.alert_total, len(rows))
        out.append(
            _section("alerts", f"Alerts since the last digest ({data.alert_total})", [lines])
        )
    if on.holdings and data.holdings:
        rows = _moves(data, data.holdings)
        note = _crypto_note(data, [mv.symbol for mv in data.holdings])
        out.append(_section("holdings", "Holdings", [_capped(rows, MAX_HOLDINGS, "moves")], note))
    return out


def headline_of(data: DigestData, on: Sections) -> str | None:
    """One sentence from market data only. It is in the subject, which shows on lock screens
    and shared channels, so holdings and watchlists never feed it."""
    if not on.market:
        return None
    spy = next((mv for mv in data.indexes if mv.symbol == "SPY"), None)
    b = data.breadth
    if spy is not None:
        text = f"S&P 500 {signed(spy.pct)}"
        if b is not None:
            text += f", {b.adv} stocks rose and {b.dec} fell"
    elif b is not None:
        text = f"{b.adv} S&P 500 stocks rose and {b.dec} fell"
    else:
        return None
    return f"Last session: {text}" if data.edition == "preopen" else text


def build_digest(data: DigestData, on: Sections | None = None) -> BuiltDigest:
    """The subject, structured content, plain text and per-section entry counts of a digest."""
    on = on or Sections()
    headline = headline_of(data, on)
    content: Content = {
        "version": 1,
        "title": EDITION_TITLE[data.edition],
        "date": f"{data.day:%a} {data.day.day} {data.day:%b %Y}",
        "headline": headline,
        "summary": (data.summary.strip() or None) if data.summary else None,
        "sections": _sections(data, on),
    }
    subject = f"{content['title']} · {data.day:%a} {data.day.day} {data.day:%b}"
    if headline:
        subject += f": {headline}"
    body, _ = render_text(content)
    counts = {s["key"]: sum(len(g["rows"]) for g in s["groups"]) for s in content["sections"]}
    return BuiltDigest(subject, body, counts, content)
