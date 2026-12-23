"""Interactive Brokers Flex Web Service (read-only): `SendRequest` -> `GetStatement` and a
mapper that follows `packages/portfolio/src/csv/brokers/ibkr.ts` rule for rule (same ids, same
withholding / cash handling), so switching between the CSV import and the sync never duplicates
rows.

IBKR's documentation cannot be fetched automatically: error codes and attribute names are from
memory and community fixtures, the parser is lenient. The token travels in the query string (as
IBKR requires); `JsonHttp` keeps query strings out of its messages. The XML comes from the
network: documents with a DTD or entities are refused before parsing (`services/sec/form4.py`).
"""

import logging
import re
import time
import urllib.parse
import xml.etree.ElementTree as ET
from collections.abc import Callable
from typing import Any

from ...providers.base import ProviderError, RateLimited, UpstreamUnavailable
from ...providers.http import HttpStatusError, JsonHttp, Send
from .base import (
    BadCredentials,
    BrokerError,
    BrokerRateLimited,
    IdMaker,
    Mapped,
    Skip,
    blank_tx,
    ccy_of,
    clean_text,
    parse_date,
    parse_number,
    withholding_tx,
)

log = logging.getLogger(__name__)

DEFAULT_BASE = "https://ndcdyn.interactivebrokers.com"
SEND_PATH = "/AccountManagement/FlexWebService/SendRequest"
GET_PATH = "/AccountManagement/FlexWebService/GetStatement"
RETRY_CODES = frozenset({"1019", "1001"})
RATE_LIMIT_CODE = "1018"
BAD_TOKEN_CODES = frozenset({"1012", "1015"})
#: IBKR allows about 10 requests a minute per token.
RETRY_WAIT_S = 10.0
RETRY_MAX_S = 120.0
MAX_MESSAGE = 200

_FORBIDDEN = re.compile(rb"<!\s*(DOCTYPE|ENTITY)", re.IGNORECASE)
_HOST = re.compile(r"^([a-z0-9-]+\.)*interactivebrokers\.com$")


def parse_xml(body: str) -> ET.Element:
    raw = body.encode("utf-8")
    if _FORBIDDEN.search(raw):
        raise BrokerError("IBKR sent a document that is not accepted")
    try:
        return ET.fromstring(raw)
    except ET.ParseError:
        raise BrokerError("IBKR sent a document that is not valid XML") from None


def _text(root: ET.Element, tag: str) -> str:
    node = root.find(tag)
    return (node.text or "").strip() if node is not None else ""


def statement_url(raw: str) -> tuple[str, str]:
    """(base, path) of the `<Url>` IBKR returned when it is an https `*.interactivebrokers.com`
    address, else the default host."""
    try:
        parts = urllib.parse.urlsplit(raw.strip())
        host = (parts.hostname or "").lower()
        port = parts.port
    except ValueError:  # malformed port, bad IPv6 literal
        return DEFAULT_BASE, GET_PATH
    if parts.scheme == "https" and _HOST.match(host) and port in (None, 443) and parts.path:
        return f"https://{host}", parts.path
    return DEFAULT_BASE, GET_PATH


class FlexClient:
    def __init__(
        self,
        token: str,
        query_id: str,
        *,
        send: Send | None = None,
        sleep: Callable[[float], None] = time.sleep,
    ) -> None:
        self._token = token
        self._query = query_id
        self._send = send
        self._sleep = sleep

    def _get(self, base: str, path: str, params: dict[str, str]) -> ET.Element:
        http = JsonHttp(base, send=self._send, provider="ibkr-flex", timeout_s=30)
        try:
            return parse_xml(http.get_text(path, params, accept="application/xml"))
        except HttpStatusError as exc:
            raise BrokerError(f"IBKR answered with HTTP {exc.status}") from None
        except RateLimited:
            raise BrokerRateLimited("IBKR is rate limiting requests; try again later") from None
        except UpstreamUnavailable:
            raise BrokerError("Could not reach IBKR; try again later") from None
        except ProviderError:
            raise BrokerError("IBKR sent an unexpected answer") from None

    @staticmethod
    def _fail(root: ET.Element) -> BrokerError:
        code = clean_text(_text(root, "ErrorCode"), 12)
        message = clean_text(_text(root, "ErrorMessage"), MAX_MESSAGE)
        if code == RATE_LIMIT_CODE:
            return BrokerRateLimited(
                "IBKR is rate limiting Flex requests; try again in a few minutes"
            )
        text = f"IBKR: {message}" if message else "IBKR refused the request"
        return (BadCredentials if code in BAD_TOKEN_CODES else BrokerError)(
            f"{text} (code {code})" if code else text
        )

    def fetch(self) -> ET.Element:
        """The Flex statement of the query (`FlexQueryResponse`)."""
        sent = self._get(DEFAULT_BASE, SEND_PATH, {"t": self._token, "q": self._query, "v": "3"})
        if _text(sent, "Status").lower() != "success":
            raise self._fail(sent)
        reference = _text(sent, "ReferenceCode")
        if not reference:
            raise BrokerError("IBKR sent an unexpected answer")
        base, path = statement_url(_text(sent, "Url"))
        waited = 0.0
        while True:
            doc = self._get(base, path, {"t": self._token, "q": reference, "v": "3"})
            if doc.tag != "FlexStatementResponse":
                return doc
            if _text(doc, "Status").lower() == "success":
                raise BrokerError("IBKR sent an unexpected answer")
            if _text(doc, "ErrorCode") in RETRY_CODES and waited < RETRY_MAX_S:
                self._sleep(RETRY_WAIT_S)
                waited += RETRY_WAIT_S
                continue
            raise self._fail(doc)


# ------------------------------------------------------------------------- mapping


def _attr(el: ET.Element, *names: str) -> str:
    """First non-empty attribute among `names` (case-insensitive, trimmed)."""
    lowered = {k.lower(): v for k, v in el.attrib.items()}
    for name in names:
        value = lowered.get(name.lower(), "").strip()
        if value:
            return value
    return ""


def map_trade(el: ET.Element, ids: IdMaker) -> Mapped | None:
    """A `<Trade>` -> buy/sell; None when it is not an execution row (silently ignored)."""
    level = _attr(el, "levelOfDetail").upper()
    if level and level != "EXECUTION":
        return None
    asset = (_attr(el, "assetCategory", "assetClass")).upper()
    if asset and asset != "STK":
        return Skip(f"{asset} trade")
    symbol = _attr(el, "symbol").upper()
    currency = ccy_of(_attr(el, "currency", "currencyPrimary"))
    date_time = _attr(el, "dateTime")
    trade_date = _attr(el, "tradeDate")
    trade_time = _attr(el, "tradeTime")
    # The CSV mapper reads DateTime, else TradeDate + TradeTime (time is dropped when the
    # date carries none of its own: parseDate defaults to 12:00).
    time_iso = parse_date(date_time) if date_time else parse_date(trade_date)
    if date_time == "" and trade_date and trade_time:
        time_iso = parse_date(f"{trade_date};{trade_time}")
    qty = parse_number(_attr(el, "quantity"))
    price = parse_number(_attr(el, "tradePrice"))
    if not symbol or not currency or not time_iso or qty is None or qty == 0 or price is None:
        return Skip("trade missing symbol, currency, date, quantity or price")
    side = _attr(el, "buySell").upper()
    is_buy = True if side.startswith("B") else False if side.startswith("S") else qty > 0
    commission = _attr(el, "ibCommission")
    fee = abs(parse_number(commission) or 0.0)
    external = ids.exec(
        _attr(el, "tradeID", "ibExecID", "transactionID"),
        [
            _attr(el, "buySell"),
            date_time or trade_date,
            trade_time,
            _attr(el, "symbol"),
            _attr(el, "currency", "currencyPrimary"),
            _attr(el, "quantity"),
            _attr(el, "tradePrice"),
            commission,
        ],
    )
    return blank_tx(
        "buy" if is_buy else "sell",
        time_iso,
        currency,
        symbol=symbol,
        quantity=abs(qty),
        price=price,
        fee=fee,
        externalId=external,
    )


def map_cash(el: ET.Element, ids: IdMaker) -> Mapped | None:
    raw_type = _attr(el, "type")
    kind = raw_type.lower()
    amount = parse_number(_attr(el, "amount"))
    currency = ccy_of(_attr(el, "currency", "currencyPrimary"))
    raw_time = _attr(el, "dateTime", "date", "reportDate", "settleDate")
    time_iso = parse_date(raw_time)
    symbol = _attr(el, "symbol").upper()
    if kind == "" and amount is None:
        return None
    if amount is None or not currency or not time_iso or amount == 0:
        return Skip("cash row missing amount, currency or date")
    description = _attr(el, "description")
    external = ids.exec(
        _attr(el, "transactionID"),
        [
            raw_type,
            raw_time,
            _attr(el, "symbol"),
            _attr(el, "currency", "currencyPrimary"),
            _attr(el, "amount"),
            description,
        ],
    )
    note = description or None
    if kind in ("dividends", "payment in lieu of dividends"):
        if not symbol or amount < 0:
            return Skip(f"{kind} without symbol or negative")
        return blank_tx(
            "dividend", time_iso, currency, symbol=symbol, amount=amount, externalId=external,
            note=note,
        )  # fmt: skip
    if kind == "withholding tax":
        if not symbol:
            return Skip("withholding tax without symbol")
        return withholding_tx(
            symbol=symbol,
            currency=currency,
            time=time_iso,
            amount=amount,
            external_id=external,
            note="Withholding tax",
        )
    if kind == "deposits/withdrawals":
        return blank_tx(
            "cashIn" if amount > 0 else "cashOut",
            time_iso,
            currency,
            amount=abs(amount),
            externalId=external,
            note=note,
        )
    if kind in ("broker interest received", "bond interest received"):
        if amount < 0:
            return Skip("negative interest received")
        return blank_tx(
            "interest", time_iso, currency, amount=amount, externalId=external, note=note
        )
    if kind in (
        "broker interest paid",
        "bond interest paid",
        "other fees",
        "commission adjustments",
    ):
        if amount > 0:
            return Skip(f"{kind} credit")
        return blank_tx("fee", time_iso, currency, amount=-amount, externalId=external, note=note)
    return Skip(f"cash type {raw_type}")


def map_statement(root: ET.Element) -> list[Mapped]:
    """Every mapped row of a Flex document: trades first, then cash, each in document order."""
    out: list[Mapped] = []
    trade_ids, cash_ids = IdMaker("ibkr:t"), IdMaker("ibkr:c")
    for el in root.iter("Trade"):
        mapped = map_trade(el, trade_ids)
        if mapped is not None:
            out.append(mapped)
    for el in root.iter("CashTransaction"):
        mapped = map_cash(el, cash_ids)
        if mapped is not None:
            out.append(mapped)
    return out


def raw_rows(mapped: list[Mapped]) -> list[dict[str, Any]]:
    return [r for r in mapped if isinstance(r, dict)]
