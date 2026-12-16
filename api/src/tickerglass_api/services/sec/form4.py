"""Pure parser of an SEC Form 4 `ownershipDocument` XML (docs/sec.md).

Input from the network is untrusted: anything with a `<!DOCTYPE` or `<!ENTITY` is refused before
it reaches the XML parser (no entity expansion, no external subsets). A value that only carries
a footnote reference (no `<value>`) is `None`.
"""

import re
import xml.etree.ElementTree as ET
from dataclasses import dataclass
from datetime import date
from xml.etree.ElementTree import Element

#: Codes of an acquisition when the document leaves out the A/D flag.
_ACQUIRE_CODES = frozenset({"P", "A", "M", "C", "X"})
_ENCODING = re.compile(rb"^\s*<\?xml[^>]*?encoding\s*=\s*[\"']([^\"']+)[\"']", re.IGNORECASE)
_FORBIDDEN = re.compile(rb"<!\s*(DOCTYPE|ENTITY)", re.IGNORECASE)


class Form4Error(ValueError):
    """The document is not a usable Form 4."""


@dataclass(frozen=True)
class Form4Trade:
    date: date
    code: str
    acquired: bool
    shares: float
    price: float | None
    owned_after: float | None
    derivative: bool


@dataclass(frozen=True)
class Form4:
    issuer_cik: int | None
    issuer_name: str
    issuer_symbol: str
    #: Names of the reporting owners, in document order.
    owners: tuple[str, ...]
    #: CIKs of the reporting owners, sorted.
    owner_ciks: tuple[int, ...]
    #: `periodOfReport`, the date the filing is about (an amendment repeats it).
    period: date | None
    #: The owners' relationships to the issuer, e.g. `Director`, `CEO`, `10% owner`.
    roles: tuple[str, ...]
    amendment: bool
    trades: tuple[Form4Trade, ...]


def _text(node: Element | None, path: str) -> str:
    found = node.find(path) if node is not None else None
    return (found.text or "").strip() if found is not None else ""


def _value(node: Element | None, path: str) -> str:
    """Text of `<path><value>..</value></path>`; "" when the value is only a footnote."""
    return _text(node, f"{path}/value")


def _number(raw: str) -> float | None:
    if not raw:
        return None
    try:
        out = float(raw.replace(",", ""))
    except ValueError:
        return None
    return out if out == out and abs(out) != float("inf") else None


def _flag(node: Element, path: str) -> bool:
    return _text(node, path).lower() in ("1", "true")


def _trade_date(raw: str) -> date | None:
    try:
        return date.fromisoformat(raw[:10])
    except ValueError:
        return None


def _roles(owner: Element) -> list[str]:
    rel = owner.find("reportingOwnerRelationship")
    if rel is None:
        return []
    roles: list[str] = []
    if _flag(rel, "isDirector"):
        roles.append("Director")
    if _flag(rel, "isOfficer"):
        roles.append(_text(rel, "officerTitle") or "Officer")
    if _flag(rel, "isTenPercentOwner"):
        roles.append("10% owner")
    if _flag(rel, "isOther"):
        roles.append(_text(rel, "otherText") or "Other")
    return roles


def _trade(node: Element, derivative: bool) -> Form4Trade | None:
    day = _trade_date(_value(node, "transactionDate"))
    code = _text(node, "transactionCoding/transactionCode").upper()
    if day is None or not code:
        return None
    shares = _number(_value(node, "transactionAmounts/transactionShares"))
    if shares is None and derivative:
        shares = _number(_value(node, "underlyingSecurity/underlyingSecurityShares"))
    if shares is None:
        return None
    flag = _value(node, "transactionAmounts/transactionAcquiredDisposedCode").upper()
    acquired = flag == "A" if flag in ("A", "D") else code in _ACQUIRE_CODES
    return Form4Trade(
        date=day,
        code=code,
        acquired=acquired,
        shares=shares,
        price=_number(_value(node, "transactionAmounts/transactionPricePerShare")),
        owned_after=_number(_value(node, "postTransactionAmounts/sharesOwnedFollowingTransaction")),
        derivative=derivative,
    )


def _require_utf8(xml: bytes) -> None:
    """Only UTF-8 / ASCII documents: other encodings (UTF-16 and UTF-32 with or without a BOM,
    a declared legacy charset) could hide a DOCTYPE from the byte scan below."""
    if b"\x00" in xml or xml.startswith((b"\xff\xfe", b"\xfe\xff")):
        raise Form4Error("only UTF-8 documents are accepted")
    try:
        xml.decode("utf-8")
    except UnicodeDecodeError:
        raise Form4Error("only UTF-8 documents are accepted") from None
    declared = _ENCODING.match(xml.removeprefix(b"\xef\xbb\xbf"))
    if declared and declared.group(1).decode("ascii", "replace").lower() not in (
        "utf-8",
        "us-ascii",
        "ascii",
    ):
        raise Form4Error("only UTF-8 documents are accepted")


def parse_form4(xml: bytes) -> Form4:
    """The parsed document; `Form4Error` for forbidden markup or a document that is not an
    `ownershipDocument`. Transaction lines that lack a date, code or share count are skipped."""
    _require_utf8(xml)
    if _FORBIDDEN.search(xml):
        raise Form4Error("DOCTYPE and ENTITY declarations are not accepted")
    try:
        root = ET.fromstring(xml)
    except ET.ParseError:
        raise Form4Error("not well-formed XML") from None
    if root.tag != "ownershipDocument":
        raise Form4Error("not an ownershipDocument")
    issuer = root.find("issuer")
    cik_raw = _text(issuer, "issuerCik")
    owners: list[str] = []
    ciks: set[int] = set()
    roles: list[str] = []
    for owner in root.findall("reportingOwner"):
        name = _text(owner, "reportingOwnerId/rptOwnerName")
        cik = _text(owner, "reportingOwnerId/rptOwnerCik")
        if cik.isdigit():
            ciks.add(int(cik))
        if name and name not in owners:
            owners.append(name)
        for role in _roles(owner):
            if role not in roles:
                roles.append(role)
    trades: list[Form4Trade] = []
    for tag, derivative, table in (
        ("nonDerivativeTransaction", False, "nonDerivativeTable"),
        ("derivativeTransaction", True, "derivativeTable"),
    ):
        for node in root.findall(f"{table}/{tag}"):
            parsed = _trade(node, derivative)
            if parsed is not None:
                trades.append(parsed)
    return Form4(
        issuer_cik=int(cik_raw) if cik_raw.isdigit() else None,
        issuer_name=_text(issuer, "issuerName"),
        issuer_symbol=_text(issuer, "issuerTradingSymbol").upper(),
        owners=tuple(owners),
        owner_ciks=tuple(sorted(ciks)),
        period=_trade_date(_text(root, "periodOfReport")),
        roles=tuple(roles),
        amendment=_text(root, "documentType").upper() == "4/A",
        trades=tuple(trades),
    )
