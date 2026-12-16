"""The digest text (docs/digest.md): a pure builder from gathered data to plain text.

Sections without content are skipped. The whole text is capped at `MAX_CHARS` (Telegram
allows 4096) by dropping entries from the longest lists, each of which then ends in
"… N more".
"""

from dataclasses import dataclass, field
from datetime import date

from .prefs import Edition, Sections

MAX_CHARS = 3500
TOP_MOVERS = 5
MAX_NAMES = 20
MAX_ALERT_LINES = 10
MAX_HOLDINGS = 15
EDITION_LABEL: dict[Edition, str] = {"close": "close", "preopen": "pre-open"}


@dataclass(frozen=True)
class Move:
    symbol: str
    pct: float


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
    summary: str | None = None


@dataclass
class BuiltDigest:
    subject: str
    body: str
    #: Section key -> entries shown, for the history list.
    sections: dict[str, int]


@dataclass
class _Group:
    label: str
    items: list[str]
    joiner: str = ", "
    shown: int = 0
    #: Entries already cut by a cap before the builder ran.
    cut: int = 0

    def render(self) -> str:
        hidden = len(self.items) - self.shown + self.cut
        head = f"{self.label} " if self.label else ""
        text = head + self.joiner.join(self.items[: self.shown])
        if hidden > 0:
            more = f"… {hidden} more"
            text = f"{text}{self.joiner}{more}" if self.shown else f"{head}{more}"
        return text


@dataclass
class _Section:
    key: str
    title: str
    lines: list[str] = field(default_factory=list)
    groups: list[_Group] = field(default_factory=list)

    def render(self) -> str:
        out = [self.title, *self.lines]
        out.extend(g.render() for g in self.groups if g.items or g.cut)
        return "\n".join(out)

    def empty(self) -> bool:
        return not self.lines and not any(g.items for g in self.groups)


def signed(pct: float) -> str:
    return f"{pct:+.2f}%"


def _moves(moves: list[Move]) -> list[str]:
    return [f"{mv.symbol} {signed(mv.pct)}" for mv in moves]


def _capped(items: list[str], limit: int, label: str, joiner: str = ", ") -> _Group:
    """A group showing `limit` entries at most; the surplus counts as "… N more"."""
    group = _Group(label, items[:limit], joiner, cut=max(len(items) - limit, 0))
    group.shown = len(group.items)
    return group


def _breadth_line(b: BreadthLine) -> str:
    parts: list[str] = []
    if b.above50 is not None:
        parts.append(f"{b.above50:.0f}% above 50-day")
    if b.above200 is not None:
        parts.append(f"{b.above200:.0f}% above 200-day")
    parts.append(f"adv/dec {b.adv}/{b.dec}")
    parts.append(f"new highs/lows {b.highs}/{b.lows}")
    if b.mco is not None:
        parts.append(f"McClellan {b.mco:+.1f}")
    return "S&P 500: " + " · ".join(parts)


def _sections(data: DigestData, on: Sections) -> list[_Section]:
    out: list[_Section] = []
    if on.market and (data.breadth is not None or data.indexes):
        s = _Section("market", "Market")
        if data.breadth is not None:
            s.lines.append(_breadth_line(data.breadth))
        if data.indexes:
            s.lines.append(" · ".join(_moves(data.indexes)))
        out.append(s)
    if on.movers and (data.up or data.down or data.gaps):
        s = _Section("movers", "Watchlist movers" if data.edition == "close" else "Watchlist")
        s.groups = [
            _capped(_moves(data.up), TOP_MOVERS, "Up:"),
            _capped(_moves(data.down), TOP_MOVERS, "Down:"),
            _capped(_moves(data.gaps), TOP_MOVERS, "Largest gaps:"),
        ]
        out.append(s)
    if on.highs and (data.highs or data.lows):
        s = _Section("highs", "52-week extremes")
        s.groups = [
            _capped(data.highs, MAX_NAMES, f"New highs ({len(data.highs)}):"),
            _capped(data.lows, MAX_NAMES, f"New lows ({len(data.lows)}):"),
        ]
        out.append(s)
    if on.earnings and data.earnings and data.earnings_day is not None:
        when = "today" if data.edition == "preopen" else "next trading day"
        s = _Section(
            "earnings", f"Earnings {when} ({data.earnings_day:%a %d %b}; dates may be estimates)"
        )
        s.groups = [_capped(data.earnings, MAX_NAMES, "")]
        out.append(s)
    if on.alerts and data.alert_total:
        s = _Section("alerts", f"Alerts since the last digest ({data.alert_total})")
        group = _capped(data.alert_lines, MAX_ALERT_LINES, "", "\n")
        group.cut += max(data.alert_total - len(data.alert_lines), 0)
        s.groups = [group]
        out.append(s)
    if on.holdings and data.holdings:
        s = _Section("holdings", "Holdings (day move)")
        s.groups = [_capped(_moves(data.holdings), MAX_HOLDINGS, "")]
        out.append(s)
    return out


def _compose(head: str, summary: str | None, sections: list[_Section]) -> str:
    blocks = [head]
    if summary:
        blocks.append(summary)
    blocks.extend(s.render() for s in sections)
    return "\n\n".join(blocks)


def subject_of(edition: Edition, day: date) -> str:
    return f"TickerGlass {EDITION_LABEL[edition]} digest · {day.isoformat()}"


def build_digest(data: DigestData, on: Sections | None = None) -> BuiltDigest:
    """The subject, text and per-section entry counts of one digest."""
    on = on or Sections()
    subject = subject_of(data.edition, data.day)
    head = subject
    sections = _sections(data, on)
    summary = data.summary.strip() if data.summary else None
    if not sections and not summary:
        body = f"{head}\n\nNothing to report."
        return BuiltDigest(subject, body, {})
    # Cut entries from the longest group until the text fits.
    for _ in range(10_000):
        text = _compose(head, summary, sections)
        if len(text) <= MAX_CHARS:
            break
        groups = [g for s in sections for g in s.groups if g.shown > 0]
        if not groups:
            text = text[: MAX_CHARS - 1] + "…"
            break
        longest = max(groups, key=lambda g: len(g.render()))
        longest.shown -= 1
    else:  # pragma: no cover - the loop shrinks every pass
        text = text[:MAX_CHARS]
    counts = {
        s.key: (len(s.lines) + sum(g.shown for g in s.groups)) for s in sections if not s.empty()
    }
    return BuiltDigest(subject, text, counts)
