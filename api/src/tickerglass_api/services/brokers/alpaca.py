"""Alpaca (read-only): account check and the account activities feed.

Only `api.alpaca.markets` / `paper-api.alpaca.markets` are ever called, over https with
redirects off (`providers/http.py`), and only GET endpoints: the keys can trade, this code never
does. `map_activity` is pure.
"""

import logging
import re
import time
from collections.abc import Callable, Mapping
from datetime import date, timedelta
from typing import Any

from ...providers.base import ProviderError, RateLimited, UpstreamUnavailable
from ...providers.http import HttpStatusError, JsonHttp, Send
from .base import (
    BadCredentials,
    BrokerError,
    BrokerRateLimited,
    Mapped,
    Skip,
    blank_tx,
    ccy_of,
    parse_date,
    parse_number,
    withholding_tx,
)

log = logging.getLogger(__name__)

LIVE_URL = "https://api.alpaca.markets"
PAPER_URL = "https://paper-api.alpaca.markets"
PAGE_SIZE = 100
MAX_PAGES = 200
#: Re-read this far behind the cursor (late postings); the importer dedupes by id.
LOOKBACK_DAYS = 7

_DIVIDENDS = frozenset({"DIV", "DIVCGL", "DIVCGS", "DIVROC", "DIVFT"})
_WITHHOLDING = {"DIVNRA": "Withholding tax", "DIVTW": "Withholding tax", "DIVFEE": "Dividend fee"}
_CASH_KINDS = _DIVIDENDS | frozenset(_WITHHOLDING) | {"CSD", "CSW", "FEE", "CFEE", "INT"}
#: Pause between pages: Alpaca allows 200 requests a minute per account.
PAGE_GAP_S = 0.5
_OPTION = re.compile(r"^[A-Z.]{1,6}\d{6}[CP]\d{8}$")


class AlpacaClient:
    def __init__(
        self,
        key_id: str,
        secret_key: str,
        *,
        paper: bool,
        send: Send | None = None,
        sleep: Callable[[float], None] = time.sleep,
    ) -> None:
        self._sleep = sleep
        #: True when the last `fetch` stopped at `MAX_PAGES` with more to read.
        self.truncated = False
        self._http = JsonHttp(
            PAPER_URL if paper else LIVE_URL,
            send=send,
            headers={"APCA-API-KEY-ID": key_id, "APCA-API-SECRET-KEY": secret_key},
            provider="alpaca-broker",
        )

    def _get(self, path: str, params: Mapping[str, str]) -> Any:
        try:
            return self._http.get(path, params)
        except HttpStatusError as exc:
            if exc.status in (401, 403):
                raise BadCredentials("Alpaca rejected the credentials") from None
            raise BrokerError(f"Alpaca answered with HTTP {exc.status}") from None
        except RateLimited:
            raise BrokerRateLimited(
                "Alpaca is rate limiting requests; try again in a few minutes"
            ) from None
        except UpstreamUnavailable:
            raise BrokerError("Could not reach Alpaca; try again later") from None
        except ProviderError:
            raise BrokerError("Alpaca sent an unexpected answer") from None

    def check(self) -> str:
        """`GET /v2/account`: the account currency (BadCredentials when the keys are refused)."""
        body = self._get("/v2/account", {})
        currency = ccy_of(body.get("currency") if isinstance(body, dict) else None)
        return currency or "USD"

    def fetch(
        self, after: date | None, on_page: Callable[[], None] | None = None
    ) -> list[dict[str, Any]]:
        """Activities in ascending order, at most `MAX_PAGES` pages of `PAGE_SIZE` (`truncated`
        says whether more were left). `on_page` runs before each page after the first."""
        self.truncated = False
        params: dict[str, str] = {"direction": "asc", "page_size": str(PAGE_SIZE)}
        if after is not None:
            params["after"] = (after - timedelta(days=LOOKBACK_DAYS)).isoformat()
        out: list[dict[str, Any]] = []
        for n in range(MAX_PAGES):
            if n:
                self._sleep(PAGE_GAP_S)
                if on_page is not None:
                    on_page()
            page = self._get("/v2/account/activities", params)
            if not isinstance(page, list):
                raise BrokerError("Alpaca sent an unexpected answer")
            rows = [r for r in page if isinstance(r, dict)]
            out.extend(rows)
            last = rows[-1].get("id") if rows else None
            if len(page) < PAGE_SIZE or not isinstance(last, str):
                break
            params["page_token"] = last
        else:
            self.truncated = True
        return out


def activity_date(activity: Mapping[str, Any]) -> date | None:
    """The day an activity belongs to (for the sync cursor)."""
    raw = activity.get("transaction_time") or activity.get("date")
    if not isinstance(raw, str):
        return None
    try:
        return date.fromisoformat(raw[:10])
    except ValueError:
        return None


def _str(value: Any) -> str:
    return value.strip() if isinstance(value, str) else ""


def _num(value: Any) -> float | None:
    if isinstance(value, bool):
        return None
    if isinstance(value, int | float):
        return float(value)
    return parse_number(value) if isinstance(value, str) else None


def map_activity(activity: Mapping[str, Any], currency: str) -> Mapped:
    """One Alpaca account activity -> a `TxIn` dict, or `Skip(reason)`."""
    kind = _str(activity.get("activity_type")).upper()
    ident = _str(activity.get("id"))
    if not kind:
        return Skip("no activity type")
    if not ident:
        return Skip(f"{kind} without id")
    external_id = f"alpaca:{ident}"
    symbol = _str(activity.get("symbol")).upper()

    if kind == "FILL":
        side = _str(activity.get("side")).lower()
        if side in ("sell_short", "buy_to_cover"):
            return Skip("short")
        if side not in ("buy", "sell"):
            return Skip("FILL with unknown side")
        if _OPTION.match(symbol):
            return Skip("option")
        qty, price = _num(activity.get("qty")), _num(activity.get("price"))
        time = parse_date(_str(activity.get("transaction_time")))
        if not symbol or qty is None or qty <= 0 or price is None or price < 0 or time is None:
            return Skip("FILL missing symbol, quantity, price or time")
        return blank_tx(
            side, time, currency, symbol=symbol, quantity=qty, price=price, externalId=external_id
        )

    if kind not in _CASH_KINDS:
        return Skip(kind)  # SPLIT, SPIN, JNL*, REORG, ...: counted by type
    time = parse_date(_str(activity.get("date")) or _str(activity.get("transaction_time")))
    amount = _num(activity.get("net_amount"))
    if time is None or amount is None or amount == 0:
        return Skip(f"{kind} missing date or amount")
    note = _str(activity.get("description")) or None

    if kind in _DIVIDENDS:
        if not symbol or amount < 0:
            return Skip(f"{kind} without symbol or negative")
        return blank_tx(
            "dividend", time, currency, symbol=symbol, amount=amount, externalId=external_id,
            note=note,
        )  # fmt: skip
    if kind in _WITHHOLDING:
        if not symbol:
            return Skip(f"{kind} without symbol")
        return withholding_tx(
            symbol=symbol,
            currency=currency,
            time=time,
            amount=amount,
            external_id=external_id,
            note=_WITHHOLDING[kind],
        )
    if kind == "CSD":
        return blank_tx("cashIn", time, currency, amount=abs(amount), externalId=external_id)
    if kind == "CSW":
        return blank_tx("cashOut", time, currency, amount=abs(amount), externalId=external_id)
    if kind in ("FEE", "CFEE"):
        if amount > 0:
            return Skip(f"{kind} credit")
        return blank_tx(
            "fee", time, currency, symbol=symbol or None, amount=-amount, externalId=external_id,
            note=note,
        )  # fmt: skip
    if kind == "INT":
        if amount > 0:
            return blank_tx(
                "interest", time, currency, amount=amount, externalId=external_id, note=note
            )
        return blank_tx("fee", time, currency, amount=-amount, externalId=external_id, note=note)
    return Skip(kind)
