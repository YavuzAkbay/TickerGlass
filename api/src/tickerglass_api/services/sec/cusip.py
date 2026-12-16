"""CUSIP helpers for the 13F holders (docs/sec.md): the check digit, CUSIPs found in a Schedule
13D/G document (the structured XML since 2025, HTML or plain text before) and the company-name
matching used when no 13D/G names one."""

import html
import re
import xml.etree.ElementTree as ET

_CHARS = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ*@#"
_TOKEN = r"([0-9A-Z]{3}[ \-]?[0-9A-Z]{3}[ \-]?[0-9A-Z]{3})"
_AFTER = re.compile(
    r"CUSIP(?:\s+(?:NO\.?|NUMBER|#))?\)?\s*[:#.\-–]?\s*\(?\s*" + _TOKEN + r"\b", re.IGNORECASE
)
_BEFORE = re.compile(r"\b([0-9A-Z]{9})\s*\(\s*CUSIP", re.IGNORECASE)
_TAGS = re.compile(r"<[^>]*>")
_SPACE = re.compile(r"\s+")


def check_digit(first8: str) -> str:
    """The ninth character of a CUSIP given its first eight."""
    total = 0
    for i, ch in enumerate(first8):
        value = _CHARS.index(ch)
        if i % 2 == 1:
            value *= 2
        total += value // 10 + value % 10
    return str((10 - total % 10) % 10)


def valid_cusip(text: str) -> bool:
    """Nine characters with a correct check digit and at least three digits (rules out words)."""
    value = text.strip().upper()
    if len(value) != 9 or any(c not in _CHARS for c in value):
        return False
    return sum(c.isdigit() for c in value) >= 3 and check_digit(value[:8]) == value[8]


def _clean(token: str) -> str:
    return re.sub(r"[ \-]", "", token).upper()


def extract_cusips(body: bytes) -> list[str]:
    """Valid CUSIPs in a document, in order of appearance, without duplicates: the text of XML
    elements whose name contains `cusip`, then the number after (or before) the word CUSIP."""
    text = body.decode("utf-8", errors="replace")
    found: list[str] = []

    def add(token: str) -> None:
        value = _clean(token)
        if valid_cusip(value) and value not in found:
            found.append(value)

    head = text.lstrip()[:200].lower()
    if (
        head.startswith("<?xml")
        and "<!doctype" not in text.lower()
        and "<!entity" not in text.lower()
    ):
        try:
            for element in ET.fromstring(text.encode("utf-8")).iter():
                tag = element.tag.rsplit("}", 1)[-1].lower() if isinstance(element.tag, str) else ""
                if "cusip" in tag and element.text:
                    add(element.text)
        except ET.ParseError:
            pass
    plain = _SPACE.sub(" ", html.unescape(_TAGS.sub(" ", text)))
    for match in _AFTER.finditer(plain):
        add(match.group(1))
    for match in _BEFORE.finditer(plain):
        add(match.group(1))
    return found


_DROP = frozenset(
    [
        "INC",
        "CORP",
        "CORPORATION",
        "CO",
        "COMPANY",
        "LTD",
        "LIMITED",
        "PLC",
        "LLC",
        "LP",
        "THE",
        "DEL",
        "NEW",
        "COM",
        "HLDGS",
        "HOLDINGS",
    ]
)
_COMMON = re.compile(r"\b(COM|COMMON|ORD|ORDINARY|SHS|SH|STOCK|CL|CLASS)\b")
_NOT_COMMON = re.compile(
    r"\b(PFD|PREF|PREFERRED|NOTE|NOTES|WARRANT|WARRANTS|RIGHT|RIGHTS|UNIT|UNITS|DEBENTURE|BOND|"
    r"ETF|TR|TRUST|FUND|ADR|ADS)\b"
)


def normalize_name(name: str) -> str:
    """A company name without punctuation and corporate suffixes (`Apple Inc.` -> `APPLE`)."""
    words = re.sub(r"[^A-Z0-9 ]", " ", name.upper().replace("&", " AND ")).split()
    return " ".join(w for w in words if w not in _DROP)


def is_common_class(title: str) -> bool:
    """Whether a 13F class title reads like common stock (COM, ORD SHS, CL A, ...)."""
    upper = title.upper()
    return bool(_COMMON.search(upper)) and not _NOT_COMMON.search(upper)


_CLASS = re.compile(r"\b(?:CL|CLASS)\s+([A-Z])\b")


def title_class(title: str) -> str | None:
    """The share class letter of a 13F class title (`COM CL B` -> `B`), None when it names none."""
    match = _CLASS.search(title.upper())
    return match.group(1) if match else None
