"""The `STATS:` series: fetching on demand, the local cache, and the market reads (bars, quotes,
symbol info, search) that `BarService`, `SymbolService` and `MarketService` delegate here.

Rules (docs/statistics.md): nothing is requested for an area that is not ticked; ticking one
requests nothing either; a series is downloaded when it is first opened, then checked about once
a day while it is used; unticking an area deletes its rows.
"""

import logging
import threading
import weakref
from collections.abc import Callable, Sequence
from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime, timedelta
from typing import Any

import pandas as pd
from sqlalchemy import Engine, and_, delete, func, select
from sqlalchemy.orm import Session

from ... import __version__
from ...intervals import IntervalSpec
from ...models import AppMeta, OfficialObservation, OfficialSeries, OfficialSource
from ...providers.base import BAR_COLUMNS, ProviderError, SymbolNotFound
from ...providers.guard import UpstreamGuard
from ...statsns import STATS_PREFIX, stats_symbols_in
from ..sessions import StoredInfo
from . import bls, ecb, eurostat, ons, statcan
from .agency import Agency, UnexpectedAnswer, Values
from .catalogue import (
    AREAS,
    SOURCES,
    TOTALS,
    Series,
    SeriesDef,
    all_series,
    find_series,
)
from .client import OfficialClient
from .gate import SourceGate, aware
from .periods import changes
from .search import Match, match

log = logging.getLogger(__name__)

#: AppMeta row holding the ticked areas (never exported).
CONFIG_KEY = "official_statistics"
STATS_EXCHANGE = "STATS"
#: A series is checked again this long after a success.
REFRESH_EVERY = timedelta(hours=24)
#: Longest wait for a release date the agency announced: values can be corrected before it.
REFRESH_MAX = timedelta(days=7)
#: After a failure, for a series that has stored values: doubles up to `REFRESH_EVERY`.
RETRY_FIRST = timedelta(hours=1)
#: Rough database size of one stored observation, index included (for the settings only).
ROW_BYTES = 60
#: Shortest search text: two letters match far too many stocks.
MIN_QUERY = 3
_WRITE_CHUNK = 500
AGENCIES: dict[str, Agency] = {
    "eurostat": eurostat,
    "statcan": statcan,
    "ons": ons,
    "ecb": ecb,
    "bls": bls,
}

#: Agencies whose answers name the next release.
RELEASES: dict[str, Callable[[bytes], datetime | None]] = {"ons": ons.next_release}

Row = dict[str, Any]


class AreaNotSelected(ProviderError):
    """The symbol's area is not ticked in the settings: nothing is read or requested for it."""

    def __init__(self, series: Series) -> None:
        super().__init__(
            f"Economic data for {series.area.name} is off. Turn it on in Settings, Economic data."
        )
        self.area = series.area.code


class OfficialService:
    """One per engine (`shared`): the limits and locks must be common to every caller."""

    _shared: "weakref.WeakKeyDictionary[Engine, OfficialService]" = weakref.WeakKeyDictionary()
    _shared_lock = threading.Lock()

    @classmethod
    def shared(cls, engine: Engine) -> "OfficialService":
        with cls._shared_lock:
            found = cls._shared.get(engine)
            if found is None:
                found = cls._shared[engine] = cls(engine)
            return found

    def __init__(
        self,
        engine: Engine,
        *,
        client: OfficialClient | None = None,
        now: Callable[[], datetime] = lambda: datetime.now(UTC),
    ) -> None:
        # `shared` maps the engine to this object weakly: a strong reference back would keep
        # both alive for good.
        self._engine_ref = weakref.ref(engine)
        self.client = client or OfficialClient()
        self.now = now
        self._gates = {
            s.id: SourceGate(
                lambda: self._engine,
                s,
                lambda: self.now(),
                UpstreamGuard(rate_per_min=s.rate_per_min, burst=s.burst, cooldown_max_s=0),
            )
            for s in SOURCES.values()
        }
        #: One download at a time per agency; a caller that waited then finds its rows stored.
        self._locks = {s: threading.Lock() for s in SOURCES}
        self._pool = ThreadPoolExecutor(max_workers=1, thread_name_prefix="official")
        self._queued: set[str] = set()
        self._queued_lock = threading.Lock()
        #: Failures of series that were never stored (they have no row to hold `next_check_at`):
        #: symbol -> (failures, earliest time `quotes` queues it again).
        self._retry: dict[str, tuple[int, datetime]] = {}
        self._retry_lock = threading.Lock()

    @property
    def _engine(self) -> Engine:
        engine = self._engine_ref()
        if engine is None:
            raise RuntimeError("the database engine is gone")
        return engine

    def close(self) -> None:
        self._pool.shutdown(wait=True, cancel_futures=True)

    # -- settings ------------------------------------------------------------

    @staticmethod
    def _areas(s: Session) -> frozenset[str]:
        row = s.get(AppMeta, CONFIG_KEY)
        stored = row.value.get("areas") if row is not None and isinstance(row.value, dict) else None
        return (
            frozenset(a for a in stored if a in AREAS) if isinstance(stored, list) else frozenset()
        )

    def areas(self) -> frozenset[str]:
        """The ticked areas; none until the user ticks some."""
        with Session(self._engine) as s:
            return self._areas(s)

    def set_areas(self, codes: Sequence[str]) -> None:
        """Store the ticked areas and delete the rows of the others. Requests nothing."""
        wanted = {c.upper() for c in codes}
        unknown = wanted - AREAS.keys()
        if unknown:
            raise ValueError(f"unknown areas: {', '.join(sorted(unknown))}")
        value = {"areas": [c for c in AREAS if c in wanted]}
        with Session(self._engine) as s, s.begin():
            row = s.get(AppMeta, CONFIG_KEY)
            if row is None:
                s.add(AppMeta(key=CONFIG_KEY, value=value, updated_at=self.now()))
            else:
                row.value, row.updated_at = value, self.now()
            gone = [x.symbol for x in all_series() if x.area.code not in wanted]
            for table in (OfficialObservation, OfficialSeries):
                s.execute(delete(table).where(table.series.in_(gone)))

    def clear(self) -> None:
        """Delete every downloaded value. Ticked areas and the agencies' limits stay."""
        with Session(self._engine) as s, s.begin():
            clear_downloads(s)

    def overview(self) -> Row:
        """Everything the settings show."""
        now = self.now()
        with Session(self._engine) as s:
            ticked = self._areas(s)
            counts: dict[str, int] = {
                k: n
                for k, n in s.execute(
                    select(OfficialObservation.series, func.count()).group_by(
                        OfficialObservation.series
                    )
                )
            }
            states = {r.source: r for r in s.scalars(select(OfficialSource))}
        by_area: dict[str, list[Series]] = {}
        for x in all_series():
            by_area.setdefault(x.area.code, []).append(x)
        rows = sum(counts.values())
        sources = []
        for src in SOURCES.values():
            st = states.get(src.id)
            blocked = aware(st.blocked_until) if st is not None and st.blocked_until else None
            sources.append(
                {
                    "id": src.id,
                    "name": src.name,
                    "url": src.url,
                    "licence": src.licence,
                    "licenceUrl": src.licence_url,
                    "usedToday": st.used if st is not None and st.day == now.date() else 0,
                    "dailyCap": src.daily_cap,
                    "lastSuccess": _unix(st.last_success_at) if st is not None else None,
                    "lastError": st.last_error if st is not None else None,
                    "pausedUntil": _unix(blocked)
                    if blocked is not None and blocked > now
                    else None,
                }
            )
        return {
            "areas": [
                {
                    "code": a.code,
                    "name": a.name,
                    "aliases": list(a.aliases),
                    "enabled": a.code in ticked,
                    "series": [
                        {
                            "symbol": x.symbol,
                            "name": x.kind.name,
                            "source": x.kind.source.id,
                            "stored": counts.get(x.symbol, 0),
                        }
                        for x in by_area.get(a.code, [])
                    ],
                }
                for a in AREAS.values()
            ],
            "sources": sources,
            "storage": {"series": len(counts), "values": rows, "bytes": rows * ROW_BYTES},
        }

    # -- downloading ---------------------------------------------------------

    def _known(self, symbol: str) -> Series:
        """The series of a symbol in a ticked area. `SymbolNotFound` when there is no such
        series, `AreaNotSelected` when its area is off."""
        found = find_series(symbol)
        if found is None:
            raise SymbolNotFound(symbol.strip().upper())
        if found.area.code not in self.areas():
            raise AreaNotSelected(found)
        return found

    def _due(self, s: Session, symbol: str) -> tuple[bool, bool]:
        """`(has stored values, a check is due)`."""
        state = s.get(OfficialSeries, symbol)
        if state is None or state.fetched_at is None:
            return False, True
        return True, aware(state.next_check_at) <= self.now()

    def _ensure(self, series: Series) -> None:
        """Make sure the (published) series is stored: download it now if it never was, or in the
        background, serving what is stored, when a check is due."""
        with Session(self._engine) as s:
            stored, due = self._due(s, series.symbol)
        if not stored:
            self._download(series)
        elif due:
            self._refresh_later(series)

    def _refresh_later(self, series: Series) -> None:
        with self._queued_lock:
            if series.symbol in self._queued:
                return
            self._queued.add(series.symbol)

        def run() -> None:
            try:
                # A download queued before this one may have failed for it meanwhile.
                if self._backing_off(series.symbol):
                    return
                self._download(series)
            except ProviderError as exc:
                log.info("could not refresh %s: %s", series.symbol, exc)
            except Exception:
                log.exception("could not refresh %s", series.symbol)
            finally:
                with self._queued_lock:
                    self._queued.discard(series.symbol)

        try:
            self._pool.submit(run)
        except RuntimeError:  # shutting down
            with self._queued_lock:
                self._queued.discard(series.symbol)

    def _download(self, wanted: Series) -> None:
        """Fetch `wanted`, together with the series opened before that are due and fit in the
        same request."""
        kind = wanted.kind
        with self._locks[kind.source.id]:
            with Session(self._engine) as s:
                if not self._due(s, wanted.symbol)[1]:
                    return  # another caller has just fetched it
                batch = self._batch(s, wanted)
                first = any(not self._due(s, x.symbol)[0] for x in batch)
                known = s.get(OfficialSeries, wanted.symbol)
                mark = (known.validator or "") if known is not None else ""
            source, agency = kind.source, AGENCIES[kind.source.id]
            gate = self._gates[source.id]
            plan = agency.plan(batch, self.now().date(), first)
            # Only an answer about this one series can say that it has not changed. One read by
            # another version of the app is fetched again: it may have been stored differently.
            alone = len(plan.requests) == 1 and len(batch) == 1
            version, _, validator = mark.partition(" ")
            validator = validator if alone and version == __version__ else ""
            following: datetime | None = None
            found: Values = {}
            try:
                for request in plan.requests:
                    answer = self.client.fetch(request, gate, source.timeout_s, validator)
                    if answer.body is None:
                        gate.succeeded()
                        self._unchanged(wanted.symbol)
                        self._succeeded(wanted.symbol)
                        return
                    validator = answer.validator if alone else ""
                    if source.id in RELEASES:
                        following = RELEASES[source.id](answer.body)
                    for symbol, rows in agency.read(answer.body, batch).items():
                        found.setdefault(symbol, []).extend(rows)
            except UnexpectedAnswer as exc:
                gate.failed(f"unexpected answer: {exc}")
                self._postpone(batch, str(exc))
                raise ProviderError(f"{source.name}: unexpected answer") from None
            except ProviderError as exc:
                self._postpone(batch, str(exc))
                raise
            gate.succeeded()
            errors = self._store(batch, found, plan.since, validator, following)
        if wanted.symbol in errors:
            raise ProviderError(f"{kind.source.name}: {errors[wanted.symbol]}")

    def _batch(self, s: Session, wanted: Series) -> list[Series]:
        source = wanted.kind.source
        if source.batch == "one":
            return [wanted]
        ticked = self._areas(s)
        due = set(
            s.scalars(
                select(OfficialSeries.series).where(OfficialSeries.next_check_at <= self.now())
            )
        )
        everything = source.whole and not self._due(s, wanted.symbol)[0]
        return [wanted] + [
            x
            for x in all_series()
            if (x.kind is wanted.kind if source.batch == "kind" else x.kind.source is source)
            and x.symbol != wanted.symbol
            and (x.symbol in due or everything)
            and x.area.code in ticked
        ]

    def _unchanged(self, symbol: str) -> None:
        with Session(self._engine) as s, s.begin():
            state = s.get(OfficialSeries, symbol)
            if state is not None:  # not unticked meanwhile
                state.next_check_at = self.now() + REFRESH_EVERY
                state.failures, state.error = 0, None

    def _store(
        self,
        batch: Sequence[Series],
        found: Values,
        since: int | None,
        validator: str,
        following: datetime | None,
    ) -> dict[str, str]:
        """Replace the stored values of each series (from `since` on), in one transaction. An
        answer with none, or under half of what is stored, is taken for a fault and keeps the
        old values. `following` is when the agency publishes next. Returns the faults by
        symbol."""
        now = self.now()
        wait = min(REFRESH_MAX, max(REFRESH_EVERY, (following or now) - now))
        errors: dict[str, str] = {}
        table = OfficialObservation
        with Session(self._engine) as s, s.begin():
            # Read again here: an area unticked during the request must stay empty.
            ticked = self._areas(s)
            for x in batch:
                if x.area.code not in ticked:
                    continue
                # By period: windows of an answer in parts may overlap.
                rows = sorted(dict(found.get(x.symbol, [])).items())
                mine = table.series == x.symbol
                if since is not None:
                    mine = and_(mine, table.t >= since)
                stored = s.scalar(select(func.count()).select_from(table).where(mine))
                if not rows or len(rows) * 2 < (stored or 0):
                    errors[x.symbol] = (
                        "the answer holds no values" if not rows else "values missing"
                    )
                    self._mark_failed(s, x.symbol, errors[x.symbol])
                    continue
                s.execute(delete(table).where(mine))
                for i in range(0, len(rows), _WRITE_CHUNK):
                    s.execute(
                        table.__table__.insert(),  # type: ignore[attr-defined]
                        [
                            {"series": x.symbol, "t": t, "value": v}
                            for t, v in rows[i : i + _WRITE_CHUNK]
                        ],
                    )
                s.merge(
                    OfficialSeries(
                        series=x.symbol,
                        fetched_at=now,
                        next_check_at=now + wait,
                        failures=0,
                        error=None,
                        validator=f"{__version__} {validator}" if validator else None,
                    )
                )
                self._succeeded(x.symbol)
        return errors

    def _postpone(self, batch: Sequence[Series], error: str) -> None:
        with Session(self._engine) as s, s.begin():
            for x in batch:
                self._mark_failed(s, x.symbol, error)

    def _mark_failed(self, s: Session, symbol: str, error: str) -> None:
        """Try the series again later. One that was never stored has no row: it is remembered
        in memory, which holds back `quotes` but not opening it."""
        state = s.get(OfficialSeries, symbol)
        if state is None:
            with self._retry_lock:
                failures = self._retry[symbol][0] if symbol in self._retry else 0
                self._retry[symbol] = (failures + 1, self.now() + _backoff(failures))
            return
        state.next_check_at = self.now() + _backoff(state.failures)
        state.failures += 1
        state.error = error[:200]

    def _backing_off(self, symbol: str) -> bool:
        with self._retry_lock:
            found = self._retry.get(symbol)
        return found is not None and found[1] > self.now()

    def _succeeded(self, symbol: str) -> None:
        with self._retry_lock:
            self._retry.pop(symbol, None)

    # -- market reads --------------------------------------------------------

    def _values(self, series: Series) -> list[tuple[int, float]]:
        """The stored values of a series, or the changes calculated from them."""
        table, kind = OfficialObservation, series.kind
        with Session(self._engine) as s:
            query = select(table.t, table.value).where(table.series == series.base.symbol)
            rows = [(t, v) for t, v in s.execute(query.order_by(table.t))]
        if not kind.change:
            return rows
        months = {"YOY": 12, "MOM": 1, "QOQ": 3}[kind.change]
        return changes(rows, months, digits=kind.decimals, percent=kind.form == "percent")

    def bars(
        self,
        symbol: str,
        spec: IntervalSpec,
        *,
        start: int | None = None,
        end: int | None = None,
        limit: int,
    ) -> tuple[pd.DataFrame, bool]:
        """Up to `limit` most recent bars with start <= ts < end (BAR_COLUMNS, ascending) and
        whether older ones exist in that range. One bar per published period, whatever shorter
        interval is asked for (no days are invented); `3mo` has the last value of each quarter."""
        series = self._known(symbol)
        self._ensure(series.base)
        values = self._values(series)
        if spec.name == "3mo":
            values = _quarters(values)
        values = [
            (t, v) for t, v in values if (start is None or t >= start) and (end is None or t < end)
        ]
        frame = pd.DataFrame(
            [(t, v, v, v, v, v, 0.0) for t, v in values[-limit:]], columns=BAR_COLUMNS
        )
        return frame, len(values) > limit

    def quotes(self, symbols: list[str]) -> list[Row]:
        """The latest published value per series, in request order. Never waits for a download: a
        series not stored yet is left out and fetched in the background. Unknown symbols and
        areas that are off are left out."""
        ticked = self.areas()
        out: list[Row] = []
        for raw in symbols:
            series = find_series(raw)
            if series is None or series.area.code not in ticked:
                continue
            with Session(self._engine) as s:
                due = self._due(s, series.base.symbol)[1]
            if due and not self._backing_off(series.base.symbol):
                self._refresh_later(series.base)
            last = self._values(series)[-2:]
            if not last:
                continue
            t, value = last[-1]
            prev = last[0][1] if len(last) > 1 else None
            change = value - prev if prev is not None else None
            out.append(
                {
                    "symbol": series.symbol,
                    "last": value,
                    "prevClose": prev,
                    "change": change,
                    # The percent change of a percentage, or of a balance, would mislead.
                    "changePercent": change / abs(prev) * 100
                    if change is not None and prev and series.kind.form == "index"
                    else None,
                    "volume": 0,
                    "currency": "",
                    "marketState": "CLOSED",
                    "time": t,
                }
            )
        return out

    def info(self, symbol: str) -> Row:
        """Symbol metadata in the shape providers answer, plus where the numbers come from."""
        series = self._known(symbol)
        return _info(series, *self._stored(series.base.symbol))

    def _stored(self, symbol: str) -> tuple[datetime | None, int | None]:
        """When the series was downloaded, and its latest period."""
        table = OfficialObservation
        with Session(self._engine) as s:
            state = s.get(OfficialSeries, symbol)
            fetched = aware(state.fetched_at) if state is not None and state.fetched_at else None
            return fetched, s.scalar(select(func.max(table.t)).where(table.series == symbol))

    def cached_info(self, symbol: str) -> StoredInfo | None:
        try:
            series = self._known(symbol)
        except ProviderError:
            return None
        return StoredInfo(_info(series, *self._stored(series.base.symbol)), fetched_at=self.now())

    def credits(self, texts: Sequence[str]) -> list[Row]:
        """Who to name for each statistic in `texts` (symbols or expressions), for callers that
        pass values on without the chart's source label. Requests nothing."""
        out: list[Row] = []
        for symbol in dict.fromkeys(x for text in texts for x in stats_symbols_in(text)):
            stored = self.cached_info(symbol)
            if stored is None:
                continue
            source = stored["source"]
            name = source["name"]
            out.append(
                {
                    "symbol": symbol,
                    "name": stored["name"],
                    "unit": source["unit"],
                    "source": f"Calculated by TickerGlass from {name} data"
                    if source["calculated"]
                    else name,
                    "url": source["datasetUrl"],
                    "notice": source["statement"],
                }
            )
        return out

    def search(self, query: str) -> tuple[list[Row], list[Row]]:
        """Matches to list before the provider's (the query names a kind of series, or the
        namespace), and those to list after; see `search.match` for what matches. A series
        whose area is off is listed, marked as such, when the query names both its area and its
        kind. With every area off, a kind alone lists the European totals. Requests nothing."""
        text = query.strip()
        everything = text.upper() in (STATS_EXCHANGE, STATS_PREFIX)
        explicit = text.upper().startswith(STATS_PREFIX)
        words = text[len(STATS_PREFIX) :] if explicit else text
        if not everything and (not words or (len(words) < MIN_QUERY and not explicit)):
            return [], []
        ticked = self.areas()
        first: list[tuple[bool, int, Row]] = []
        rest: list[tuple[bool, int, Row]] = []
        # A namespace query lists what is published; changes follow their series otherwise.
        listed = (x for base in all_series() for x in (base, *base.variants[1:]))
        for x in all_series() if everything else listed:
            on = x.area.code in ticked
            found = (
                Match(score=0, kind=True, area=True, term=True) if everything else match(words, x)
            )
            if found is None or (everything and not on):
                continue
            both = found.kind and found.area
            if not on and not both and (ticked or not found.kind or x.area.code not in TOTALS):
                continue
            lead = both or (on and (explicit or found.term))
            (first if lead else rest).append((not on, -found.score, _found_row(x, on)))
        return tuple(  # type: ignore[return-value]
            [row for _, _, row in sorted(rows, key=lambda r: r[:2])] for rows in (first, rest)
        )


def _backoff(failures: int) -> timedelta:
    return min(REFRESH_EVERY, RETRY_FIRST * (1 << min(failures, 10)))


def _found_row(series: Series, on: bool) -> Row:
    return {
        "symbol": series.symbol,
        "name": series.name,
        "exchange": series.kind.source.name,
        "type": "economy",
        "typeDisplay": "Economy" if on else "Economy, off",
    }


def clear_downloads(session: Session) -> None:
    """Delete the downloaded values, in the caller's transaction."""
    for table in (OfficialObservation, OfficialSeries):
        session.execute(delete(table))


def _unix(dt: datetime | None) -> int | None:
    return int(aware(dt).timestamp()) if dt is not None else None


def _quarters(values: Sequence[tuple[int, float]]) -> list[tuple[int, float]]:
    """The last value of each calendar quarter, dated on the quarter's first day."""
    out: dict[int, float] = {}
    for t, v in values:
        day = datetime.fromtimestamp(t, UTC)
        out[int(day.replace(month=(day.month - 1) // 3 * 3 + 1).timestamp())] = v
    return sorted(out.items())


def _info(series: Series, fetched_at: datetime | None, latest: int | None) -> Row:
    kind: SeriesDef = series.kind
    hint = kind.decimals
    credit = kind.credit or kind.source
    # The notice names the period of the data, so there is none before the first download.
    period = datetime.fromtimestamp(latest, UTC).strftime("%B %Y") if latest is not None else None
    statement = (
        kind.source.statement.format(
            title=kind.title, date=period, fetched=f"{fetched_at:%Y-%m-%d}"
        )
        if period and fetched_at
        else ""
    )
    return {
        "symbol": series.symbol,
        "name": series.name,
        "exchange": STATS_EXCHANGE,
        "exchangeName": credit.name,
        "type": "index",
        "currency": "",
        "timezone": "UTC",
        "session": None,
        "priceHint": hint,
        "minTick": float(f"1e-{hint}"),
        "hasIntraday": False,
        "source": {
            "id": kind.source.id,
            "name": credit.name,
            "dataset": kind.dataset,
            "datasetUrl": kind.page or eurostat.dataset_url(kind),
            "licence": credit.licence,
            "licenceUrl": credit.licence_url,
            "unit": kind.unit,
            "form": kind.form,
            "decimals": kind.decimals,
            "every": kind.every,
            "calculated": bool(kind.change or kind.growth),
            # The same series as published and as changes, for the switch on the chart's card.
            "variants": [{"symbol": x.symbol, "change": x.kind.change} for x in series.variants],
            "note": kind.note,
            "statement": statement,
            "fetchedAt": _unix(fetched_at),
        },
    }
