"""The insider sweep behind the screener's insider fields (docs/sec.md): a peer of `HoldersJob`,
started and stopped with the app.

Idle until the admin turns `screenerInsiders` on and SEC is configured. Then, hourly (and right
after the switch is turned on), one pass refreshes the Form 4 filings of every stock-class
screener symbol whose insider state is older than 20 hours, one symbol at a time and at most
5 SEC requests per second so interactive reads keep headroom, and recomputes `screener_insiders`
from the stored rows with the same summary function the insider panel uses. The pass runs in a
thread; the `job_leases` row `sec-insider-sweep` keeps several workers from sweeping at once and
a heartbeat thread renews it. One symbol's failure is logged and skipped; SEC pushing back ends
the pass (the next tick resumes where it stopped).
"""

import asyncio
import contextlib
import logging
import threading
import time
from collections.abc import Callable
from datetime import UTC, date, datetime, timedelta
from typing import Any

from sqlalchemy import Engine, delete, func, select
from sqlalchemy.orm import Session

from ...models import AppMeta, ScreenerInsider, ScreenerSymbol, SecFetchState, SecTicker
from ...providers.base import ProviderError, UpstreamUnavailable
from ...settings import Settings
from ..screener.lease import RENEW_EVERY, Lease
from .base import RETRY_AFTER_FAILURE, sec_ticker, utc
from .client import backing_off
from .config import SEC_CONFIG_KEY, resolve_identity, screener_insiders_enabled
from .insiders import SUMMARY_DAYS, InsiderService, summary_of

log = logging.getLogger(__name__)

LEASE_NAME = "sec-insider-sweep"
STATE_KEY = "sec_insider_sweep_state"
TICK_S = 3600.0
FIRST_DELAY_S = 300.0
STOP_WAIT_S = 10.0
#: A symbol is swept again when its filings were last checked longer ago than this.
STALE_AFTER = timedelta(hours=20)
#: SEC requests per second the sweep spends (SEC's limit is 10; the process limiter 8).
SWEEP_RATE = 3.0
#: This many upstream failures in a row end a pass (a single bad symbol does not).
MAX_CONSECUTIVE_FAILURES = 3


def eligible(engine: Engine) -> dict[str, int]:
    """`{symbol: cik}` of the stock-class screener symbols SEC knows (from the stored ticker
    map; no request)."""
    with Session(engine) as session:
        symbols = session.scalars(
            select(ScreenerSymbol.symbol).where(
                ScreenerSymbol.cls == "stocks", ScreenerSymbol.tombstoned_at.is_(None)
            )
        ).all()
        ciks = {t: c for t, c in session.execute(select(SecTicker.ticker, SecTicker.cik))}
    out: dict[str, int] = {}
    for symbol in symbols:
        ticker = sec_ticker(symbol)
        cik = ciks.get(ticker) if ticker is not None else None
        if cik is not None:
            out[symbol] = cik
    return out


def _flag(row: AppMeta) -> bool:
    return isinstance(row.value, dict) and row.value.get("screenerInsiders") is True


def _attempts(engine: Engine) -> dict[int, datetime | None]:
    with Session(engine) as session:
        result = session.execute(select(SecFetchState.cik, SecFetchState.last_attempt))
        return {c: at for c, at in result}


def _checked(engine: Engine) -> dict[int, datetime | None]:
    with Session(engine) as session:
        return {
            c: at for c, at in session.execute(select(SecFetchState.cik, SecFetchState.checked_at))
        }


def is_pending(checked: datetime | None, now: datetime) -> bool:
    return checked is None or now - utc(checked) >= STALE_AFTER


def load_state(engine: Engine) -> dict[str, Any]:
    with Session(engine) as session:
        row = session.get(AppMeta, STATE_KEY)
        return dict(row.value) if row is not None and isinstance(row.value, dict) else {}


def update_state(engine: Engine, now: datetime, *, error: str | None) -> None:
    value = {"last_run_at": now.isoformat(), "error": error}
    with Session(engine) as session, session.begin():
        row = session.get(AppMeta, STATE_KEY)
        if row is None:
            session.add(AppMeta(key=STATE_KEY, value=value, updated_at=now))
        else:
            row.value = value
            row.updated_at = now


def clear_rows(engine: Engine) -> None:
    """Forget every stored summary (the feature was switched off): the fields go back to null."""
    with Session(engine) as session, session.begin():
        session.execute(delete(ScreenerInsider))


def recompute(engine: Engine, now: datetime) -> int:
    """Rewrite `screener_insiders` from the stored trades: every symbol whose filings were
    fetched at least once gets a row (zeros without trades), others and symbols that left the
    universe get none. Returns the number of rows."""
    today = now.date()
    symbols = eligible(engine)
    checked = _checked(engine)
    rows: list[ScreenerInsider] = []
    with Session(engine) as session:
        for symbol, cik in symbols.items():
            if checked.get(cik) is None:
                continue
            s = summary_of(session, cik, today)
            rows.append(
                ScreenerInsider(
                    symbol=symbol,
                    cik=cik,
                    net_value=s["net_value"],
                    net_shares=s["net_shares"],
                    buyers=s["buyers"],
                    sellers=s["sellers"],
                    buys=s["buys"],
                    sells=s["sells"],
                    as_of=today,
                    computed_at=now,
                )
            )
    with Session(engine) as session, session.begin():
        # Re-read the switch in the writing transaction: an admin may have turned it off (and
        # cleared the rows) while this pass computed.
        row = session.get(AppMeta, SEC_CONFIG_KEY)
        if not (isinstance(row, AppMeta) and _flag(row)):
            return 0
        session.execute(delete(ScreenerInsider))
        session.add_all(rows)
    return len(rows)


def status(engine: Engine, now: datetime, running: bool) -> dict[str, Any]:
    """The `screenerInsiders` block of `GET /api/sec/config`."""
    symbols = eligible(engine)
    checked = _checked(engine)
    with Session(engine) as session:
        swept = len(session.scalars(select(ScreenerInsider.symbol)).all())
    state = load_state(engine)
    return {
        "enabled": screener_insiders_enabled(engine),
        "symbols": len(symbols),
        "swept": swept,
        "pending": sum(1 for cik in symbols.values() if is_pending(checked.get(cik), now)),
        "lastRunAt": state.get("last_run_at"),
        "running": running,
        "error": state.get("error"),
    }


class InsiderSweepJob:
    def __init__(
        self,
        engine: Engine,
        settings: Settings,
        *,
        insiders: Callable[[], InsiderService],
        now: Callable[[], datetime] | None = None,
        lease: Lease | None = None,
        tick_s: float = TICK_S,
        first_delay_s: float = FIRST_DELAY_S,
        renew_every_s: float = RENEW_EVERY.total_seconds(),
        sleep: Callable[[float], None] = time.sleep,
        rate: float = SWEEP_RATE,
    ) -> None:
        self._engine = engine
        self._settings = settings
        self._insiders = insiders
        self._now = now or (lambda: datetime.now(UTC))
        self.lease = lease or Lease(engine, LEASE_NAME)
        self._tick_s = tick_s
        self._first_delay_s = first_delay_s
        self._renew_every_s = renew_every_s
        self._sleep = sleep
        self._gap = 1.0 / rate
        self._task: asyncio.Task[None] | None = None
        self._manual: threading.Thread | None = None
        self._wake: asyncio.Event | None = None
        self._busy = threading.Lock()
        self._stopping = threading.Event()
        self._lost = threading.Event()
        self._idle = threading.Event()
        self._idle.set()

    # -- state ---------------------------------------------------------------

    @property
    def running(self) -> bool:
        return self._busy.locked()

    def active(self) -> bool:
        """Whether a sweep runs anywhere: here, or in another worker holding the lease."""
        return self.running or self.lease.holder(self._now()) is not None

    def unavailable(self) -> str | None:
        """Why no sweep can run (not configured, switched off), else None."""
        if resolve_identity(self._engine, self._settings).user_agent is None:
            return "the SEC User-Agent is not configured"
        if not screener_insiders_enabled(self._engine):
            return "the insider screener fields are not enabled"
        return None

    def status(self) -> dict[str, Any]:
        return status(self._engine, self._now(), self.active())

    # -- lifecycle -----------------------------------------------------------

    def start(self) -> None:
        self._stopping.clear()
        self._wake = asyncio.Event()
        self._task = asyncio.create_task(self._loop(), name="sec-insider-sweep")

    def wake(self) -> None:
        """Sweep soon (the admin just switched the fields on)."""
        if self._wake is not None:
            self._wake.set()

    async def stop(self) -> None:
        self._stopping.set()
        task, self._task = self._task, None
        manual, self._manual = self._manual, None
        if task is not None:
            task.cancel()
            with contextlib.suppress(asyncio.CancelledError):
                await task
        if manual is not None or not self._idle.is_set():
            await asyncio.to_thread(self._idle.wait, STOP_WAIT_S)

    async def _loop(self) -> None:
        delay = self._first_delay_s
        while True:
            assert self._wake is not None
            with contextlib.suppress(TimeoutError):
                await asyncio.wait_for(self._wake.wait(), timeout=delay)
            self._wake.clear()
            delay = self._tick_s
            try:
                await asyncio.to_thread(self.tick)
            except asyncio.CancelledError:
                raise
            except Exception:
                log.exception("insider sweep failed")

    # -- passes --------------------------------------------------------------

    def _begin(self) -> bool:
        if not self._busy.acquire(blocking=False):
            return False
        try:
            claimed = self.lease.acquire(self._now())
        except Exception:
            self._busy.release()
            raise
        if not claimed:
            log.info("insider sweep skipped: another worker holds the lease")
            self._busy.release()
            return False
        self._lost.clear()
        self._idle.clear()
        return True

    def tick(self) -> bool:
        """One scheduled pass; True when it ran. Idle while off or not configured."""
        if self.unavailable() is not None or not self._begin():
            return False
        self._run()
        return True

    async def run_now(self) -> bool:
        """Start a pass in the background; False when one is already running."""
        if not await asyncio.to_thread(self._begin):
            return False
        self._manual = threading.Thread(target=self._run, name="sec-insider-now", daemon=True)
        self._manual.start()
        return True

    def _heartbeat(self, done: threading.Event) -> None:
        while not done.wait(self._renew_every_s):
            try:
                if not self.lease.acquire(self._now()):
                    self._lost.set()
                    return
            except Exception:
                log.exception("could not renew the insider sweep lease")
                self._lost.set()
                return

    def _halted(self) -> bool:
        return self._stopping.is_set() or self._lost.is_set()

    def _run(self) -> None:
        """The claimed pass (always releases the claim)."""
        done = threading.Event()
        beat = threading.Thread(target=self._heartbeat, args=(done,), name="sec-insider-lease")
        beat.start()
        error: str | None = None
        try:
            error = self._sweep()
        except Exception as exc:
            log.warning(
                "insider sweep failed: %s", exc, exc_info=not isinstance(exc, ProviderError)
            )
            error = str(exc)[:300] or "sweep failed"
        finally:
            done.set()
            beat.join()
            try:
                if not self._stopping.is_set():
                    update_state(self._engine, self._now(), error=error)
            except Exception:
                log.exception("could not store the insider sweep state")
            try:
                self.lease.release()
            except Exception:
                log.exception("could not release the insider sweep lease")
            self._busy.release()
            self._idle.set()

    def _sweep(self) -> str | None:
        """Refresh the stale symbols, then recompute. Returns an error text or None."""
        service = self._insiders()
        if not service.sync_tickers():
            return "the SEC User-Agent is not configured"
        symbols = eligible(self._engine)
        checked = _checked(self._engine)
        attempts = _attempts(self._engine)
        now = self._now()

        def recently_failed(symbol: str) -> bool:
            at = attempts.get(symbols[symbol])
            return at is not None and now - utc(at) < RETRY_AFTER_FAILURE

        def order(symbol: str) -> tuple[bool, datetime]:
            cik = symbols[symbol]
            done = checked.get(cik)
            # Never fetched first (those that failed lately after the others), then the
            # longest ago.
            return done is not None, done or attempts.get(cik) or now

        todo = sorted(
            (
                s
                for s, cik in symbols.items()
                if is_pending(checked.get(cik), now) and not recently_failed(s)
            ),
            key=order,
        )
        failed = refreshed = streak = 0
        error: str | None = None
        for symbol in todo:
            if self._halted() or not screener_insiders_enabled(self._engine):
                break
            started = time.monotonic()
            requests = 0
            try:
                requests = service.refresh(symbol, SUMMARY_DAYS)
                refreshed += 1
                streak = 0
            except UpstreamUnavailable as exc:
                failed += 1
                streak += 1
                log.info("insider sweep: %s unavailable: %s", symbol, exc)
                if backing_off() or streak >= MAX_CONSECUTIVE_FAILURES:
                    # SEC pushes back or is down: more requests would only make it worse.
                    error = f"SEC EDGAR unavailable: {exc}"[:300]
                    break
            except ProviderError as exc:
                failed += 1
                streak = 0
                log.info("insider sweep: %s skipped: %s", symbol, exc)
            finally:
                spare = max(requests, 1) * self._gap - (time.monotonic() - started)
                if spare > 0:
                    self._sleep(spare)
        enabled = screener_insiders_enabled(self._engine) and not self._stopping.is_set()
        # No new filings and the same day: the rows would come out identical.
        if enabled and (refreshed or self._rows_outdated(self._now().date())):
            count = recompute(self._engine, self._now())
            log.info("insider sweep: %d symbols, %d failed, %d rows", len(todo), failed, count)
        if error is None and failed:
            error = f"{failed} symbols could not be fetched"
        return error

    def _rows_outdated(self, today: date) -> bool:
        """Whether any stored row is from an earlier day (the window slides) or none exist."""
        with Session(self._engine) as session:
            oldest = session.scalar(select(func.min(ScreenerInsider.as_of)))
        return oldest is None or oldest != today
