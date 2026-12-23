"""Form 13F data sets (docs/sec.md): parse SEC's quarterly bulk ZIPs and store, per security, who
holds it and how that changed since the previous quarter.

`run_ingest` finds the newest window on SEC's data-sets page, downloads it and the one before to
a temp directory, stages the positions of every filer in a throw-away SQLite file (the INFOTABLE
has millions of rows), and writes compact results to the main database: `f13_securities`,
`f13_holders` (top 50 per security + the largest closed positions) and `f13_filers`. Readers
follow `sec_13f_state` in `app_meta`, which names the period and is written last, so a failed or
interrupted ingest leaves the previous data in place. The temp directory is always removed.

The parser goes by header name and fails loudly (`F13Error`) when a required column or file is
missing: that means SEC changed the layout (see form_13f_readme.pdf in the data sets).
"""

import csv
import errno
import io
import logging
import re
import shutil
import sqlite3
import tempfile
import urllib.parse
import zipfile
import zlib
from collections import Counter
from collections.abc import Callable, Iterator, Sequence
from dataclasses import dataclass
from datetime import date, datetime, timedelta
from pathlib import Path
from typing import Any

from sqlalchemy import Engine, delete, insert
from sqlalchemy.orm import Session

from ...models import AppMeta, F13Filer, F13Holder, F13Security
from ...providers.base import ProviderError
from .client import LocalDiskError, SecClient

log = logging.getLogger(__name__)

PAGE_URL = "https://www.sec.gov/data-research/sec-markets-data/form-13f-data-sets"
STATE_KEY = "sec_13f_state"
#: Uncompressed size one ZIP member may reach (zip-bomb guard).
MAX_MEMBER_BYTES = 2 * 1024**3
TOP_HOLDERS = 50
TOP_CLOSED = 20
#: Rows per bulk write.
CHUNK = 2000
#: Filings before this date report VALUE in thousands of dollars, later ones in dollars.
VALUE_IN_DOLLARS_FROM = date(2023, 1, 3)
_BATCH = 20000

_WINDOW = re.compile(
    r"""href\s*=\s*["']([^"']*?(\d{2}[a-z]{3}\d{4})-(\d{2}[a-z]{3}\d{4})_form13f\.zip)["']""",
    re.IGNORECASE,
)
_MONTHS = {
    m: i
    for i, m in enumerate(
        ("JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"), 1
    )
}
_DMY = re.compile(r"(\d{1,2})-([A-Za-z]{3})-(\d{4})")

Progress = Callable[[], None]


class F13Error(ProviderError):
    """The data set is unusable: the layout changed, the ZIP is damaged or unsafe."""


class F13Aborted(F13Error):
    """The ingest was stopped (shutdown, lost lease), not the data's fault: the window is not
    remembered as failed."""


# ------------------------------------------------------------------ windows and dates


@dataclass(frozen=True)
class Window:
    name: str
    url: str
    end: date


def parse_date(text: str) -> date | None:
    """`14-NOV-2026` or `2026-11-14`; None when it is neither."""
    value = text.strip()
    match = _DMY.fullmatch(value)
    try:
        if match:
            month = _MONTHS.get(match.group(2).upper())
            return date(int(match.group(3)), month, int(match.group(1))) if month else None
        return date.fromisoformat(value[:10]) if value else None
    except ValueError:
        return None


def parse_windows(page: bytes | str) -> list[Window]:
    """The `*_form13f.zip` links of the data-sets page, newest window first."""
    html = page.decode("utf-8", errors="replace") if isinstance(page, bytes) else page
    found: dict[str, Window] = {}
    for href, _, end_text in _WINDOW.findall(html):
        end = parse_date(end_text[:2] + "-" + end_text[2:5] + "-" + end_text[5:])
        name = href.rsplit("/", 1)[-1].lower()
        if end is not None and name not in found:
            found[name] = Window(name, urllib.parse.urljoin(PAGE_URL, href), end)
    return sorted(found.values(), key=lambda w: w.end, reverse=True)


# ------------------------------------------------------------------ reading the ZIP


class _Capped(io.RawIOBase):
    """A member's stream that refuses to yield more than `cap` bytes."""

    def __init__(self, raw: Any, cap: int) -> None:
        self._raw = raw
        self._cap = cap
        self._n = 0

    def readable(self) -> bool:
        return True

    def readinto(self, buffer: Any) -> int:
        data = self._raw.read(len(buffer))
        self._n += len(data)
        if self._n > self._cap:
            raise F13Error("13F data set: a file is larger than allowed once unpacked")
        buffer[: len(data)] = data
        return len(data)

    def close(self) -> None:
        self._raw.close()
        super().close()


def _check_members(zf: zipfile.ZipFile) -> dict[str, str]:
    """`{UPPER_NAME: name}` of the members; unsafe names refuse the whole ZIP."""
    names: dict[str, str] = {}
    for info in zf.infolist():
        name = info.filename
        if "/" in name or "\\" in name or ".." in name or "\x00" in name or name.startswith("."):
            raise F13Error("13F data set: unsafe file name in the ZIP")
        names[name.upper()] = name
    return names


def _table(
    zf: zipfile.ZipFile,
    members: dict[str, str],
    stem: str,
    required: Sequence[str],
    optional: Sequence[str] = (),
    *,
    cap: int,
) -> Iterator[tuple[str, ...]]:
    """The rows of `<stem>.tsv` as tuples of `required` + `optional` columns (an absent optional
    column reads as ""); rows too short for the header are skipped."""
    name = members.get(f"{stem}.TSV")
    if name is None:
        raise F13Error(f"13F data set: {stem}.tsv is missing (SEC changed the layout?)")
    info = zf.getinfo(name)
    if info.file_size > cap:
        raise F13Error(f"13F data set: {name} is larger than allowed once unpacked")
    with zf.open(info) as raw:
        text = io.TextIOWrapper(
            io.BufferedReader(_Capped(raw, cap)), encoding="utf-8-sig", errors="replace", newline=""
        )
        reader = csv.reader(text, delimiter="\t", quoting=csv.QUOTE_NONE)
        header = next(reader, None)
        if header is None:
            raise F13Error(f"13F data set: {name} is empty")
        index = {h.strip().upper(): i for i, h in enumerate(header)}
        missing = [c for c in required if c not in index]
        if missing:
            raise F13Error(
                f"13F data set: {name} lacks the column(s) {', '.join(missing)} "
                "(SEC changed the layout?)"
            )
        want = [index[c] for c in required] + [index.get(c, -1) for c in optional]
        top = max(want)
        for row in reader:
            if len(row) <= top:
                continue
            yield tuple(row[i].strip() if i >= 0 else "" for i in want)


# ------------------------------------------------------------------ staging


@dataclass
class Staged:
    period: date
    #: Filers with a usable filing of the period.
    filers: dict[int, str]
    #: cusip -> (largest position value seen, issuer, class title)
    meta: dict[str, tuple[float, str, str]]
    filings: int


def _new_stage(path: Path) -> sqlite3.Connection:
    db = sqlite3.connect(path)
    db.execute("PRAGMA journal_mode=OFF")
    db.execute("PRAGMA synchronous=OFF")
    db.execute("CREATE TABLE pos (tag TEXT, cik INTEGER, cusip TEXT, shares REAL, value REAL)")
    db.execute(
        "CREATE TABLE agg (tag TEXT, cik INTEGER, cusip TEXT, shares REAL, value REAL, "
        "PRIMARY KEY (tag, cik, cusip)) WITHOUT ROWID"
    )
    db.execute("CREATE TABLE curf (cik INTEGER PRIMARY KEY)")
    return db


def _choose(
    subs: dict[str, tuple[int, str, date, date]], covers: dict[str, tuple[str, str]], period: date
) -> tuple[dict[str, int], dict[int, str]]:
    """Per filer the accessions that make up its holdings of `period`: the newest original (13F-HR)
    or restating amendment, plus the NEW HOLDINGS amendments filed after it. `({accession: cik},
    {cik: name})`."""
    base: dict[int, tuple[tuple[date, str], str]] = {}
    extra: dict[int, list[tuple[tuple[date, str], str]]] = {}
    unknown: dict[int, list[tuple[tuple[date, str], str]]] = {}
    has_original = {
        cik for cik, form, _, rep in subs.values() if form == "13F-HR" and rep == period
    }
    for acc, (cik, form, filed, rep) in subs.items():
        if rep != period:
            continue
        key = (filed, acc)
        kind = covers.get(acc, ("", ""))[0]
        if form == "13F-HR" or (form == "13F-HR/A" and "RESTATEMENT" in kind):
            if cik not in base or key > base[cik][0]:
                base[cik] = (key, acc)
        elif form == "13F-HR/A" and "NEW HOLDINGS" in kind:
            extra.setdefault(cik, []).append((key, acc))
        elif form == "13F-HR/A":
            unknown.setdefault(cik, []).append((key, acc))
    # An amendment of a blank or other type counts as a restatement when the filer has no
    # original for the period (the amendment is then all there is); otherwise it is ignored.
    for cik, amendments in unknown.items():
        if cik in has_original:
            continue
        for key, acc in amendments:
            if cik not in base or key > base[cik][0]:
                base[cik] = (key, acc)
    chosen: dict[str, int] = {}
    names: dict[int, str] = {}
    for cik, (key, acc) in base.items():
        chosen[acc] = cik
        names[cik] = covers.get(acc, ("", ""))[1][:200] or f"CIK {cik}"
        for later, add in extra.get(cik, []):
            if later > key:
                chosen[add] = cik
    return chosen, names


def stage_zip(
    zpath: Path,
    db: sqlite3.Connection,
    tag: str,
    *,
    cap: int = MAX_MEMBER_BYTES,
    progress: Progress | None = None,
) -> Staged:
    """Read one data set into the staging DB (`agg` rows tagged `tag`)."""
    try:
        return _stage(zpath, db, tag, cap, progress)
    except csv.Error as exc:
        raise F13Error(f"13F data set: unreadable table ({exc})") from None
    except (zipfile.BadZipFile, zlib.error, EOFError, NotImplementedError, RuntimeError) as exc:
        raise F13Error(f"13F data set: unreadable ZIP ({type(exc).__name__})") from None


def _stage(
    zpath: Path, db: sqlite3.Connection, tag: str, cap: int, progress: Progress | None
) -> Staged:
    with zipfile.ZipFile(zpath) as zf:
        members = _check_members(zf)
        subs: dict[str, tuple[int, str, date, date]] = {}
        for acc, filed_t, form, cik_t, period_t in _table(
            zf,
            members,
            "SUBMISSION",
            ("ACCESSION_NUMBER", "FILING_DATE", "SUBMISSIONTYPE", "CIK", "PERIODOFREPORT"),
            cap=cap,
        ):
            form = form.upper()
            filed, rep = parse_date(filed_t), parse_date(period_t)
            if (
                not acc
                or not form.startswith("13F-HR")
                or not cik_t.isdigit()
                or filed is None
                or rep is None
            ):
                continue
            subs[acc] = (int(cik_t), form, filed, rep)
        counts = Counter(rep for _, form, _, rep in subs.values() if form == "13F-HR")
        if not counts:
            raise F13Error("13F data set: no 13F-HR filings in it")
        period = counts.most_common(1)[0][0]
        covers = {
            acc: (kind.upper(), name)
            for acc, kind, name in _table(
                zf,
                members,
                "COVERPAGE",
                ("ACCESSION_NUMBER", "AMENDMENTTYPE", "FILINGMANAGER_NAME"),
                cap=cap,
            )
        }
        chosen, names = _choose(subs, covers, period)
        count, meta = _stage_positions(zf, members, db, tag, subs, chosen, cap, progress)
    db.execute(
        "INSERT INTO agg SELECT tag, cik, cusip, SUM(shares), SUM(value) FROM pos "
        "GROUP BY tag, cik, cusip"
    )
    db.execute("DELETE FROM pos")
    db.commit()
    log.info("13F data set %s: period %s, %d filers, %d positions", tag, period, len(names), count)
    return Staged(period=period, filers=names, meta=meta, filings=len(chosen))


def _number(text: str) -> float | None:
    try:
        value = float(text.replace(",", ""))
    except ValueError:
        return None
    return value if value == value and abs(value) != float("inf") else None


def normalize_cusip(text: str) -> str | None:
    value = text.strip().upper()
    return value if len(value) == 9 and value.isalnum() else None


def _stage_positions(
    zf: zipfile.ZipFile,
    members: dict[str, str],
    db: sqlite3.Connection,
    tag: str,
    subs: dict[str, tuple[int, str, date, date]],
    chosen: dict[str, int],
    cap: int,
    progress: Progress | None,
) -> tuple[int, dict[str, tuple[float, str, str]]]:
    """Stream the INFOTABLE: long, share-counted positions of the chosen filings only."""
    meta: dict[str, tuple[float, str, str]] = {}
    batch: list[tuple[str, int, str, float, float]] = []
    total = 0
    rows = _table(
        zf,
        members,
        "INFOTABLE",
        (
            "ACCESSION_NUMBER",
            "NAMEOFISSUER",
            "TITLEOFCLASS",
            "CUSIP",
            "VALUE",
            "SSHPRNAMT",
            "SSHPRNAMTTYPE",
            "PUTCALL",
        ),
        cap=cap,
    )
    for acc, issuer, title, cusip_t, value_t, shares_t, kind, putcall in rows:
        cik = chosen.get(acc)
        if cik is None or putcall or kind.upper() != "SH":
            continue
        cusip = normalize_cusip(cusip_t)
        shares, value = _number(shares_t), _number(value_t)
        if cusip is None or shares is None or value is None or shares <= 0:
            continue
        if subs[acc][2] < VALUE_IN_DOLLARS_FROM:
            value *= 1000
        batch.append((tag, cik, cusip, shares, value))
        best = meta.get(cusip)
        if best is None or value > best[0]:
            meta[cusip] = (value, issuer[:200], title[:100])
        if len(batch) >= _BATCH:
            total += len(batch)
            _flush(db, batch, progress)
    total += len(batch)
    _flush(db, batch, progress)
    return total, meta


def _flush(
    db: sqlite3.Connection,
    batch: list[tuple[str, int, str, float, float]],
    progress: Progress | None,
) -> None:
    if batch:
        db.executemany("INSERT INTO pos VALUES (?, ?, ?, ?, ?)", batch)
        batch.clear()
    if progress is not None:
        progress()


# ------------------------------------------------------------------ results


def _chunks(rows: Sequence[Any], size: int = CHUNK) -> Iterator[Sequence[Any]]:
    for i in range(0, len(rows), size):
        yield rows[i : i + size]


@dataclass(frozen=True)
class Outcome:
    period: date
    prev_period: date | None
    filers: int
    securities: int


def _tick(progress: Progress | None) -> None:
    if progress is not None:
        progress()


def _drop_generation(engine: Engine, gen: int) -> None:
    with Session(engine) as session, session.begin():
        for model in (F13Holder, F13Security, F13Filer):
            session.execute(delete(model).where(model.gen == gen))


def publish(
    engine: Engine,
    db: sqlite3.Connection,
    cur: Staged,
    prev: Staged | None,
    *,
    window: str,
    now: datetime,
    progress: Progress | None = None,
) -> Outcome:
    """Compute the per-security totals and holders from the staged positions and store them.

    Write-then-swap: every row goes in under a fresh generation (committed in chunks, `progress`
    called between steps), and one transaction then writes the state naming that generation and
    deletes the other generations. Readers only look at the state's generation, so a failure or
    shutdown at any point leaves the previous data intact (the new rows are removed)."""
    state_now = load_state(engine)
    gen = int(state_now.get("gen") or 0) + 1
    # Rows a crashed ingest left behind (any generation but the live one) go first.
    with Session(engine) as session, session.begin():
        for model in (F13Holder, F13Security, F13Filer):
            session.execute(delete(model).where(model.gen != int(state_now.get("gen") or 0)))
    try:
        return _publish(engine, db, cur, prev, gen, window, now, progress)
    except BaseException:
        try:
            _drop_generation(engine, gen)
        except Exception:
            log.exception("could not remove the rows of the failed 13F ingest")
        raise


def _publish(
    engine: Engine,
    db: sqlite3.Connection,
    cur: Staged,
    prev: Staged | None,
    gen: int,
    window: str,
    now: datetime,
    progress: Progress | None,
) -> Outcome:
    period = cur.period
    have_prev = prev is not None
    db.execute("DROP TABLE pos")  # empty by now; frees its pages before the merge
    _tick(progress)
    db.execute(
        "CREATE TABLE merged AS SELECT cik, cusip, "
        "SUM(CASE WHEN tag = 'cur' THEN shares ELSE 0 END) AS shares, "
        "SUM(CASE WHEN tag = 'cur' THEN value ELSE 0 END) AS value, "
        "SUM(CASE WHEN tag = 'prev' THEN shares ELSE 0 END) AS prev "
        "FROM agg GROUP BY cik, cusip"
    )
    _tick(progress)
    db.execute("DROP TABLE agg")
    db.execute("CREATE INDEX merged_cusip ON merged (cusip)")
    _tick(progress)
    db.executemany("INSERT INTO curf VALUES (?)", [(c,) for c in cur.filers])
    names = {**(prev.filers if prev else {}), **cur.filers}
    meta = {**(prev.meta if prev else {}), **cur.meta}

    securities: list[dict[str, Any]] = []
    for row in db.execute(
        "SELECT cusip, SUM(shares > 0), SUM(shares), SUM(value), SUM(prev > 0), SUM(prev), "
        "SUM(shares > 0 AND prev = 0), "
        "SUM(shares = 0 AND prev > 0 AND cik IN (SELECT cik FROM curf)), "
        "SUM(shares > 0 AND prev > 0 AND shares > prev), "
        "SUM(shares > 0 AND prev > 0 AND shares < prev) FROM merged GROUP BY cusip"
    ):
        cusip, holders, shares, value, holders_prev, shares_prev, new, closed, inc, dec = row
        _, issuer, title = meta.get(cusip, (0.0, "", ""))
        securities.append(
            {
                "gen": gen,
                "period": period,
                "cusip": cusip,
                "issuer": issuer,
                "title": title,
                "holders": holders,
                "shares": shares,
                "value": value,
                "holders_prev": holders_prev if have_prev else 0,
                "shares_prev": shares_prev if have_prev else 0.0,
                "new": new if have_prev else 0,
                "closed": closed if have_prev else 0,
                "increased": inc if have_prev else 0,
                "decreased": dec if have_prev else 0,
            }
        )
    _tick(progress)
    for part in _chunks(securities):
        with Session(engine) as session, session.begin():
            session.execute(insert(F13Security), list(part))
        _tick(progress)

    used: set[int] = set()
    pending: list[dict[str, Any]] = []

    def flush() -> None:
        for part in _chunks(pending):
            with Session(engine) as session, session.begin():
                session.execute(insert(F13Holder), list(part))
            _tick(progress)
        pending.clear()

    queries = [
        (
            "SELECT cusip, cik, shares, value, prev, rn FROM (SELECT cusip, cik, shares, value, "
            "prev, ROW_NUMBER() OVER (PARTITION BY cusip ORDER BY shares DESC, cik) AS rn "
            f"FROM merged WHERE shares > 0) WHERE rn <= {TOP_HOLDERS}"
        )
    ]
    if have_prev:
        queries.append(
            "SELECT cusip, cik, shares, value, prev, rn FROM (SELECT cusip, cik, shares, value, "
            "prev, ROW_NUMBER() OVER (PARTITION BY cusip ORDER BY prev DESC, cik) AS rn "
            "FROM merged WHERE shares = 0 AND prev > 0 AND cik IN (SELECT cik FROM curf)) "
            f"WHERE rn <= {TOP_CLOSED}"
        )
    for sql in queries:
        for cusip, cik, shares, value, prev_shares, rank in db.execute(sql):
            used.add(cik)
            pending.append(
                {
                    "gen": gen,
                    "period": period,
                    "cusip": cusip,
                    "filer_cik": cik,
                    "shares": shares,
                    "value": value,
                    "prev_shares": prev_shares if have_prev else 0.0,
                    "rank": rank,
                }
            )
            if len(pending) >= _BATCH:
                flush()
    flush()

    filers = [{"gen": gen, "cik": c, "name": names.get(c, f"CIK {c}")[:200]} for c in sorted(used)]
    for part in _chunks(filers):
        with Session(engine) as session, session.begin():
            session.execute(insert(F13Filer), list(part))
    _tick(progress)  # the last chance to abort: what follows is one short transaction
    state = {
        "gen": gen,
        "window": window,
        "period": period.isoformat(),
        "prev_period": prev.period.isoformat() if prev else None,
        "ingested_at": now.isoformat(),
        "filers": len(cur.filers),
        "securities": len(securities),
        "error": None,
    }
    with Session(engine) as session, session.begin():
        _write_state(session, state, now)
        for model in (F13Holder, F13Security, F13Filer):
            session.execute(delete(model).where(model.gen != gen))
    return Outcome(period, prev.period if prev else None, len(cur.filers), len(securities))


# ------------------------------------------------------------------ state


def load_state(engine: Engine) -> dict[str, Any]:
    with Session(engine) as session:
        row = session.get(AppMeta, STATE_KEY)
        return dict(row.value) if row is not None and isinstance(row.value, dict) else {}


def _write_state(session: Session, state: dict[str, Any], now: datetime) -> None:
    row = session.get(AppMeta, STATE_KEY)
    if row is None:
        session.add(AppMeta(key=STATE_KEY, value=state, updated_at=now))
    else:
        row.value = state
        row.updated_at = now


def update_state(engine: Engine, now: datetime, **changes: Any) -> None:
    """Merge `changes` into the stored state."""
    with Session(engine) as session, session.begin():
        row = session.get(AppMeta, STATE_KEY)
        current = dict(row.value) if row is not None and isinstance(row.value, dict) else {}
        current.update(changes)
        _write_state(session, current, now)


# ------------------------------------------------------------------ orchestration


#: Free disk space needed in the work directory: two ZIPs (~100 MB each) plus the staging
#: database and its merge (about 1.5 GB for a full quarter).
MIN_FREE_BYTES = 2 * 1024**3
#: A failed window is not tried again by the scheduled pass for this long.
FAILED_RETRY = timedelta(hours=24)
#: The data sets (about 200 MB) are not downloaded again for this long, not even when an ingest
#: was cut short (the app was closed) or by "Ingest now".
DOWNLOAD_GAP = timedelta(hours=1)
_WORK_PREFIX = "tickerglass-13f-"


def _work_dir(parent: Path | None, min_free: int) -> Path:
    """A fresh temp directory under `parent` (the app data directory) with enough free space;
    leftovers of a crashed ingest are removed first (the job lease makes this one the only)."""
    if parent is not None:
        parent.mkdir(parents=True, exist_ok=True)
        for old in parent.glob(_WORK_PREFIX + "*"):
            shutil.rmtree(old, ignore_errors=True)
    where = parent if parent is not None else Path(tempfile.gettempdir())
    try:
        free = shutil.disk_usage(where).free
    except OSError:
        free = min_free
    if free < min_free:
        raise F13Error(
            f"not enough disk space for the 13F download in {where}: "
            f"need about {min_free // 1024**2} MB free, {free // 1024**2} MB available"
        )
    return Path(tempfile.mkdtemp(prefix=_WORK_PREFIX, dir=parent))


def _is_disk_full(exc: BaseException) -> bool:
    if isinstance(exc, LocalDiskError):
        return True
    if isinstance(exc, sqlite3.OperationalError):
        return "full" in str(exc).lower()
    return isinstance(exc, OSError) and exc.errno in (errno.ENOSPC, errno.EDQUOT)


def download_wait(
    state: dict[str, Any], now: datetime, *, interrupted_only: bool = False
) -> timedelta | None:
    """How long until the data sets may be downloaded again, None when they may be now.
    `interrupted_only` ignores a finished ingest (`publish` drops `downloaded_at`)."""
    waits = []
    for key in ("downloaded_at",) if interrupted_only else ("downloaded_at", "ingested_at"):
        try:
            left = datetime.fromisoformat(state[key]) + DOWNLOAD_GAP - now
        except (KeyError, TypeError, ValueError):
            continue
        # A date in the future (the clock was changed) does not count.
        if timedelta(0) < left <= DOWNLOAD_GAP:
            waits.append(left)
    return max(waits, default=None)


def run_ingest(
    engine: Engine,
    client: SecClient,
    now: datetime,
    *,
    force: bool = False,
    progress: Progress | None = None,
    work_parent: Path | None = None,
    min_free_bytes: int = MIN_FREE_BYTES,
    max_member_bytes: int = MAX_MEMBER_BYTES,
    max_download_bytes: int | None = None,
) -> Outcome | None:
    """Ingest the newest window unless it is the one already stored, or failed less than 24 hours
    ago (`force` ingests anyway). Blocking: run it in a thread. `None` when there was nothing to
    do; `ProviderError` / `UpstreamUnavailable` when SEC or the data set fails (stored data
    stays, the window is remembered as failed)."""
    if not force and download_wait(load_state(engine), now, interrupted_only=True) is not None:
        return None
    windows = parse_windows(client.get_bytes(PAGE_URL))
    if not windows:
        raise F13Error("SEC EDGAR: no 13F data set links on the data sets page")
    newest = windows[0]
    state = load_state(engine)
    if not force:
        if state.get("window") == newest.name:
            return None
        failed_at = state.get("failed_at")
        if state.get("failed_window") == newest.name and isinstance(failed_at, str):
            try:
                if now - datetime.fromisoformat(failed_at) < FAILED_RETRY:
                    return None
            except ValueError:
                pass
    try:
        return _ingest(
            engine,
            client,
            newest,
            windows[1] if len(windows) > 1 else None,
            now,
            progress,
            work_parent,
            min_free_bytes,
            max_member_bytes,
            max_download_bytes,
        )
    except F13Aborted:
        raise
    except BaseException as exc:
        try:
            update_state(engine, now, failed_window=newest.name, failed_at=now.isoformat())
        except Exception:
            log.exception("could not store the failed 13F window")
        if _is_disk_full(exc):
            raise F13Error("not enough disk space for the 13F ingest") from None
        raise


def _ingest(
    engine: Engine,
    client: SecClient,
    newest: Window,
    older: Window | None,
    now: datetime,
    progress: Progress | None,
    work_parent: Path | None,
    min_free_bytes: int,
    max_member_bytes: int,
    max_download_bytes: int | None,
) -> Outcome:
    options: dict[str, Any] = {}
    if max_download_bytes is not None:
        options["max_bytes"] = max_download_bytes
    work = _work_dir(work_parent, min_free_bytes)
    db: sqlite3.Connection | None = None
    try:
        db = _new_stage(work / "stage.sqlite")
        update_state(engine, now, downloaded_at=now.isoformat())
        staged: list[Staged] = []
        for tag, window in (("cur", newest), ("prev", older)):
            if window is None:
                continue
            zpath = work / f"{tag}.zip"
            client.download(window.url, zpath, progress=progress, **options)
            try:
                staged.append(stage_zip(zpath, db, tag, cap=max_member_bytes, progress=progress))
            finally:
                zpath.unlink(missing_ok=True)
        cur = staged[0]
        prev = staged[1] if len(staged) > 1 else None
        if prev is not None and prev.period >= cur.period:
            raise F13Error("13F data sets: the previous window is not older than the newest")
        return publish(engine, db, cur, prev, window=newest.name, now=now, progress=progress)
    finally:
        if db is not None:
            db.close()
        shutil.rmtree(work, ignore_errors=True)


__all__ = [
    "F13Aborted",
    "F13Error",
    "Outcome",
    "Window",
    "load_state",
    "parse_date",
    "parse_windows",
    "publish",
    "run_ingest",
    "stage_zip",
    "update_state",
]
