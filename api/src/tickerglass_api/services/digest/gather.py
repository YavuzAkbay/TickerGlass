"""Reads the data of one user's digest (docs/digest.md). Database only; never a provider.

Everything stale is left out rather than shown as news: snapshots count only when they are of
the session the edition is about (the day itself after the close, the previous trading day
before the open).
"""

from collections.abc import Iterable, Sequence
from datetime import UTC, date, datetime, time, timedelta
from zoneinfo import ZoneInfo

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from ... import models as m
from ...settings import Settings
from ..breadth.compute import derive
from ..breadth.store import BreadthStore
from ..calendar import calendar_items
from ..holidays import US_TZ, next_trading_day, previous_trading_day
from ..macro.bls_schedule import COVERED_UNTIL
from ..macro.store import day_start, events_between
from ..screener.universe import guess_class
from .build import BreadthLine, DigestData, Move, SymbolInfo
from .prefs import DigestPrefs, Edition

BREADTH_UNIVERSE = "SP500"
INDEX_SYMBOLS = ("SPY", "QQQ", "IWM")
GAP_MIN_PCT = 1.0
#: How far back the first digest of a user looks for fired alerts.
FIRST_ALERT_WINDOW = timedelta(hours=24)
ALERT_LINES = 10
_CHUNK = 500
MAX_NAME = 40


def watched_symbols(session: Session, list_ids: Sequence[str]) -> list[str]:
    """Symbols of the (owner-scoped) session's watchlists, all of them or only `list_ids`."""
    seen: dict[str, None] = {}
    q = select(m.Watchlist.items).order_by(m.Watchlist.created_at, m.Watchlist.id)
    if list_ids:
        q = q.where(m.Watchlist.id.in_(list(list_ids)))
    for items in session.scalars(q):
        for it in items or []:
            if isinstance(it, dict) and it.get("type") == "symbol":
                sym = it.get("symbol")
                if isinstance(sym, str) and sym:
                    seen[sym.upper()] = None
    return list(seen)


def held_symbols(session: Session) -> list[str]:
    """Symbols with a positive net quantity (buys minus sells) in any portfolio of the owner.
    Splits are not applied: a symbol only counts when its raw buys exceed its sells."""
    net: dict[str, float] = {}
    rows = session.execute(
        select(
            m.PortfolioTransaction.symbol,
            m.PortfolioTransaction.kind,
            m.PortfolioTransaction.quantity,
        )
        .join(m.Portfolio, m.Portfolio.id == m.PortfolioTransaction.portfolio_id)
        .where(m.PortfolioTransaction.kind.in_(("buy", "sell")))
    )
    for symbol, kind, qty in rows:
        if not symbol or qty is None:
            continue
        key = symbol.upper()
        net[key] = net.get(key, 0.0) + (qty if kind == "buy" else -qty)
    return sorted(s for s, q in net.items() if q > 1e-9)


def _snapshots(
    session: Session, symbols: Iterable[str], session_day: date
) -> dict[str, m.ScreenerSnapshot]:
    """Snapshots of the session. Crypto days end at midnight UTC, after the nightly run, so in
    the evening the newest finished one is the day before: that one counts too (all crypto of a
    digest is of one day, see `_crypto_day`)."""
    wanted = sorted(set(symbols))
    out: dict[str, m.ScreenerSnapshot] = {}
    before = session_day - timedelta(days=1)
    for i in range(0, len(wanted), _CHUNK):
        part = wanted[i : i + _CHUNK]
        for row in session.scalars(
            select(m.ScreenerSnapshot).where(
                m.ScreenerSnapshot.symbol.in_(part),
                m.ScreenerSnapshot.as_of_date.in_((session_day, before)),
            )
        ):
            if row.as_of_date == session_day or guess_class(row.symbol) == "crypto":
                out[row.symbol] = row
    newest = max((r.as_of_date for s, r in out.items() if guess_class(s) == "crypto"), default=None)
    return {s: r for s, r in out.items() if guess_class(s) != "crypto" or r.as_of_date == newest}


def _crypto_day(snaps: dict[str, m.ScreenerSnapshot], session_day: date) -> date | None:
    """The day the crypto moves are of, when it is not the session itself."""
    days = {r.as_of_date for s, r in snaps.items() if guess_class(s) == "crypto"}
    return next((d for d in days if d != session_day), None)


def _moves_of(
    snaps: dict[str, m.ScreenerSnapshot], symbols: Iterable[str], attr: str
) -> list[Move]:
    """`Move`s of the symbols that have a snapshot with a value in column `attr`."""
    out: list[Move] = []
    for symbol in symbols:
        snap = snaps.get(symbol)
        value = getattr(snap, attr) if snap is not None else None
        if value is not None:
            out.append(Move(symbol, float(value), snap.last if snap else None))
    return out


def symbol_info(session: Session, symbols: Iterable[str]) -> dict[str, SymbolInfo]:
    """Name and asset class per symbol. A symbol outside the bundled universe is stored with
    itself as its name, which counts as no name."""
    wanted = sorted(set(symbols))
    out = {s: SymbolInfo(None, guess_class(s)) for s in wanted}
    for i in range(0, len(wanted), _CHUNK):
        part = wanted[i : i + _CHUNK]
        for row in session.scalars(
            select(m.ScreenerSymbol).where(m.ScreenerSymbol.symbol.in_(part))
        ):
            name = " ".join((row.name or "").split())
            if len(name) > MAX_NAME:
                name = name[: MAX_NAME - 1].rstrip() + "…"
            out[row.symbol] = SymbolInfo(name if name != row.symbol else None, row.cls)
    return out


def session_of(edition: Edition, day: date, extra: Sequence[date]) -> date:
    """The trading session an edition reports on."""
    return day if edition == "close" else previous_trading_day(day, extra=extra)


def _breadth(session: Session, session_day: date) -> BreadthLine | None:
    rows = BreadthStore._counts(session, BREADTH_UNIVERSE)
    if not rows or rows[-1].day != session_day:
        return None

    def last(metric: str) -> float | None:
        series = derive(rows, metric)
        return series[-1][1] if series and series[-1][0] == session_day else None

    row = rows[-1]
    return BreadthLine(
        day=row.day,
        above50=last("ABOVE50"),
        above200=last("ABOVE200"),
        adv=row.adv,
        dec=row.dec,
        highs=row.highs,
        lows=row.lows,
        mco=last("MCO"),
    )


def _earnings(
    session: Session,
    symbols: list[str],
    edition: Edition,
    day: date,
    zone: ZoneInfo,
    extra: Sequence[date],
) -> tuple[list[str], date]:
    """Symbols reporting today (pre-open) or on the next trading day (close)."""
    target = day if edition == "preopen" else next_trading_day(day, extra=extra)
    start = int(datetime.combine(target, time(0), zone).astimezone(UTC).timestamp())
    end = int(
        datetime.combine(target + timedelta(days=1), time(0), zone).astimezone(UTC).timestamp()
    )
    if not symbols:
        return [], target
    items = calendar_items(
        session,
        start=start,
        end=end,
        kinds=frozenset({"earnings"}),
        scope="watchlists",
        symbols=symbols,
    )
    return [i.symbol for i in items], target


def _macro(session: Session, data: DigestData, extra: Sequence[date]) -> None:
    """Releases of medium and high impact, by New York date: today (pre-open), or from tomorrow
    to the next trading day (close), so those on an exchange holiday are not lost."""
    first = target = data.day
    if data.edition == "close":
        first = data.day + timedelta(days=1)
        target = next_trading_day(data.day, extra=extra)
    rows = events_between(
        session, day_start(first), day_start(target + timedelta(days=1)), "medium"
    )
    data.macro_day = target
    data.macro_no_bls = target > COVERED_UNTIL
    if not rows:
        return
    times = [datetime.fromtimestamp(row.t, US_TZ) for row in rows]
    data.macro_span = (times[0].date(), times[-1].date())
    several = times[0].date() != times[-1].date()
    for row, at in zip(rows, times, strict=True):
        day = f"{at:%a %d %b} " if several else ""
        period = f", {row.period}" if row.period else ""
        data.macro.append(f"{day}{at:%H:%M} ET {row.title}{period}")


def _alert_line(row: m.AlertLog) -> str:
    """`name: message`, with the symbol in front unless one of them already has it."""
    text = f"{row.alert_name}: {row.message}" if row.alert_name else row.message
    if row.symbol and row.symbol not in text:
        text = f"{row.symbol} · {text}"
    text = " ".join(text.split())
    return text if len(text) <= 160 else text[:159].rstrip() + "…"


def alerts_since(session: Session, cursor: int | None, now: datetime) -> tuple[int, list[str], int]:
    """(count, up to `ALERT_LINES` newest lines, newest log id) of the owner's alert-log
    entries after `cursor` (a first digest looks back `FIRST_ALERT_WINDOW`)."""
    q = select(m.AlertLog)
    if cursor is not None:
        q = q.where(m.AlertLog.id > cursor)
    else:
        q = q.where(m.AlertLog.fired_at >= now - FIRST_ALERT_WINDOW)
    total = session.scalar(select(func.count()).select_from(q.subquery())) or 0
    rows = list(session.scalars(q.order_by(m.AlertLog.id.desc()).limit(ALERT_LINES)))
    newest = session.scalar(select(func.max(m.AlertLog.id))) or 0
    lines = [_alert_line(r) for r in rows]
    return total, lines, int(newest)


def previous_cursor(session: Session, edition: str, day: date) -> int | None:
    """`alert_cursor` of the owner's newest digest other than the (edition, day) one (a digest
    that is being replaced does not count), None before the first. 0 means "no alerts covered
    yet" and reads as None."""
    cursor = session.scalar(
        select(m.Digest.alert_cursor)
        .where(~((m.Digest.edition == edition) & (m.Digest.day == day)))
        .order_by(m.Digest.created_at.desc(), m.Digest.id.desc())
        .limit(1)
    )
    return cursor if cursor else None


def gather(
    session: Session,
    settings: Settings,
    prefs: DigestPrefs,
    edition: Edition,
    day: date,
    now: datetime,
    zone: ZoneInfo,
) -> tuple[DigestData, int]:
    """The data of an owner's digest and the alert cursor it covers."""
    extra = settings.market_extra_holidays
    on = prefs.sections
    session_day = session_of(edition, day, extra)
    data = DigestData(edition=edition, day=day)
    watched = watched_symbols(session, prefs.lists)
    # Holdings are private: they feed nothing unless that section is on.
    held = held_symbols(session) if on.holdings else []

    if on.market:
        data.breadth = _breadth(session, session_day)
        snaps = _snapshots(session, INDEX_SYMBOLS, session_day)
        data.indexes = _moves_of(snaps, INDEX_SYMBOLS, "chg1d_pct")
    snaps = _snapshots(session, [*watched, *held], session_day)
    data.crypto_day = _crypto_day(snaps, session_day)
    if on.movers:
        moves = _moves_of(snaps, watched, "chg1d_pct")
        data.up = sorted((mv for mv in moves if mv.pct > 0), key=lambda mv: -mv.pct)
        data.down = sorted((mv for mv in moves if mv.pct < 0), key=lambda mv: mv.pct)
        if edition == "preopen":
            gaps = _moves_of(snaps, watched, "gap_pct")
            data.gaps = sorted(
                (g for g in gaps if abs(g.pct) >= GAP_MIN_PCT), key=lambda g: -abs(g.pct)
            )
    if on.highs:
        both = list(dict.fromkeys([*watched, *held]))
        data.highs = [s for s in both if s in snaps and snaps[s].new_hi52]
        data.lows = [s for s in both if s in snaps and snaps[s].new_lo52]
    if on.earnings:
        data.earnings, data.earnings_day = _earnings(
            session, list(dict.fromkeys([*watched, *held])), edition, day, zone, extra
        )
    if on.macro and settings.macro_calendar:
        _macro(session, data, extra)
    cursor = previous_cursor(session, edition, day)
    total, lines, newest = alerts_since(session, cursor, now)
    if on.alerts:
        data.alert_total, data.alert_lines = total, lines
    if on.holdings:
        moves = _moves_of(snaps, held, "chg1d_pct")
        data.holdings = sorted(moves, key=lambda mv: -abs(mv.pct))
    data.info = symbol_info(session, [*watched, *held])
    return data, max(newest, cursor or 0)
