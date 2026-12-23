"""Shared pieces of the broker adapters: errors, the mapped-row types and the number / date /
hash helpers that mirror `packages/portfolio/src/csv/{parse,common}.ts` so that a synced row gets
the very same `externalId` and values as the CSV import of the same execution."""

import math
import re
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Any

MASK32 = 0xFFFFFFFF


class BrokerError(Exception):
    """The broker could not be reached or refused. The message is meant for the user (and is
    stored as `lastError`): it never contains credentials."""


class BrokerRateLimited(BrokerError):
    """The broker refused because of too many requests: the connection pauses."""


class BadCredentials(BrokerError):
    """The broker rejected the credentials."""


@dataclass(frozen=True)
class Skip:
    """An activity that is not imported; `reason` is aggregated into `SyncResult.unsupported`."""

    reason: str


#: A `TxIn`-shaped dict (camelCase keys) or a `Skip`.
Mapped = dict[str, Any] | Skip


_CONTROL = re.compile(r"[\x00-\x1f\x7f-\x9f\u2028\u2029]+")


def clean_text(text: str, limit: int) -> str:
    """Broker-provided text made safe to store and show: control characters become a space,
    runs of blanks collapse, at most `limit` characters."""
    return re.sub(r" {2,}", " ", _CONTROL.sub(" ", text)).strip()[:limit]


def blank_tx(kind: str, time: str, currency: str, **rest: Any) -> dict[str, Any]:
    return {
        "kind": kind,
        "time": time,
        "symbol": None,
        "quantity": None,
        "price": None,
        "amount": None,
        "fee": 0,
        "currency": currency,
        **rest,
    }


def withholding_tx(
    *, symbol: str, currency: str, time: str, amount: float, external_id: str, note: str
) -> dict[str, Any]:
    """Like `withholdingTx` of the CSV mappers: tax withheld (negative) is a fee tagged with the
    symbol, a refund (positive) an `interest` credit tagged with it."""
    if amount < 0:
        return blank_tx(
            "fee", time, currency, symbol=symbol, amount=-amount, externalId=external_id, note=note
        )
    return blank_tx(
        "interest",
        time,
        currency,
        symbol=symbol,
        amount=amount,
        externalId=external_id,
        note=f"{note} refund",
    )


def ccy_of(raw: str | None) -> str | None:
    c = (raw or "").strip().upper()
    return c if re.fullmatch(r"[A-Z]{3}", c) else None


# ---------------------------------------------------------------------------- hashing


def _imul(a: int, b: int) -> int:
    return (a * b) & MASK32


def hash64(text: str) -> str:
    """`hash64` of common.ts (cyrb64) over UTF-16 code units."""
    h1, h2 = 0xDEADBEEF, 0x41C6CE57
    units = text.encode("utf-16-le")
    for i in range(0, len(units), 2):
        ch = units[i] | (units[i + 1] << 8)
        h1 = _imul(h1 ^ ch, 2654435761)
        h2 = _imul(h2 ^ ch, 1597334677)
    h1 = _imul(h1 ^ (h1 >> 16), 2246822507) ^ _imul(h2 ^ (h2 >> 13), 3266489909)
    h2 = _imul(h2 ^ (h2 >> 16), 2246822507) ^ _imul(h1 ^ (h1 >> 13), 3266489909)
    return f"{h2 & MASK32:08x}{h1 & MASK32:08x}"


def hash_cells(cells: list[str]) -> str:
    return hash64("\u001f".join(c.strip() for c in cells))


class IdMaker:
    """`IdMaker` of common.ts: `<prefix>:<id>` (or `<prefix>:h<hash>` without a broker id) with a
    `#n` suffix for the n-th repeat within one run."""

    def __init__(self, prefix: str) -> None:
        self._prefix = prefix
        self._seen: dict[str, int] = {}

    def exec(self, broker_id: str | None, raw: list[str]) -> str:
        ident = (broker_id or "").strip()
        base = f"{self._prefix}:{ident}" if ident else f"{self._prefix}:h{hash_cells(raw)}"
        n = self._seen.get(base, 0) + 1
        self._seen[base] = n
        return base if n == 1 else f"{base}#{n}"


# ---------------------------------------------------------------------------- numbers


_SCI = re.compile(r"^[+-]?\d+(\.\d+)?[eE][+-]?\d+$")


def parse_number(raw: str | None) -> float | None:
    """`parseNumber(raw, '.')` of parse.ts: "1,234.56", "(12.5)", "-3", "7-"."""
    if raw is None:
        return None
    s = raw.strip()
    if s in ("", "-"):
        return None
    negative = False
    if s.startswith("(") and s.endswith(")"):
        negative = True
        s = s[1:-1]
    s = re.sub(r"[\s ']", "", s)
    if _SCI.match(s):
        n = float(s)
        return (-n if negative else n) if math.isfinite(n) else None
    if s.endswith("-"):
        negative = not negative
        s = s[:-1]
    if s.startswith("-"):
        negative = not negative
        s = s[1:]
    elif s.startswith("+"):
        s = s[1:]
    s = re.sub(r"[^0-9.,]", "", s)
    if not re.search(r"\d", s):
        return None
    s = s.replace(".", "").replace(",", "") if s.count(".") > 1 else s.replace(",", "")
    try:
        n = float(s)
    except ValueError:
        return None
    if not math.isfinite(n):
        return None
    return -n if negative else n


# ---------------------------------------------------------------------------- dates

_TIME = r"(?:[T ,;]+(\d{1,2}):?(\d{2})(?::?(\d{2}))?(?:\.\d+)?)?\s*(Z|[+-]\d{2}:?\d{2})?"
_RE_ISO = re.compile(r"^(\d{4})-(\d{1,2})-(\d{1,2})" + _TIME + "$")
_RE_YMD_SLASH = re.compile(r"^(\d{4})[/.](\d{1,2})[/.](\d{1,2})" + _TIME + "$")
_RE_COMPACT = re.compile(r"^(\d{4})(\d{2})(\d{2})" + _TIME + "$")
_RE_NUMERIC = re.compile(r"^(\d{1,2})[/.\-](\d{1,2})[/.\-](\d{2}|\d{4})" + _TIME + "$")


def _offset_min(z: str | None) -> int:
    if not z or z == "Z":
        return 0
    m = re.match(r"^([+-])(\d{2}):?(\d{2})$", z)
    if not m:
        return 0
    mins = int(m.group(2)) * 60 + int(m.group(3))
    return -mins if m.group(1) == "-" else mins


def iso_z(moment: datetime) -> str:
    return moment.astimezone(UTC).strftime("%Y-%m-%dT%H:%M:%S.000Z")


def parse_date(raw: str | None) -> str | None:
    """`parseDate(raw)` of parse.ts (default 'mdy' order): an ISO-8601 UTC string. A value
    without a zone is read as UTC; a date alone becomes 12:00:00Z."""
    if not raw:
        return None
    s = raw.strip().strip('"')
    if not s:
        return None
    match = _RE_ISO.match(s) or _RE_YMD_SLASH.match(s) or _RE_COMPACT.match(s)
    if match:
        y, mo, d = int(match.group(1)), int(match.group(2)), int(match.group(3))
    else:
        match = _RE_NUMERIC.match(s)
        if not match:
            return None
        a, b, y = int(match.group(1)), int(match.group(2)), int(match.group(3))
        if len(match.group(3)) == 2:
            y += 2000
        if a > 12:
            d, mo = a, b
        else:
            mo, d = a, b
    h, mi, sec, off = 12, 0, 0, 0
    if match.group(4) is not None:
        h = int(match.group(4))
        mi = int(match.group(5))
        sec = int(match.group(6)) if match.group(6) is not None else 0
        off = _offset_min(match.group(7))
    if h > 23 or mi > 59 or sec > 59:
        return None
    try:
        base = datetime(y, mo, d, h, mi, sec, tzinfo=UTC)
    except ValueError:
        return None
    return iso_z(base - timedelta(minutes=off))
