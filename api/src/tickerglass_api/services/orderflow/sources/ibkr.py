"""Interactive Brokers, through the user's own Client Portal Gateway: the `sbd` depth ladder.

Depth only, one ladder per account. It is not documented whether an update holds the whole
ladder or changed rows only, so rows are kept by their index, each replaced whole; rows that
contradict the book (on the wrong side of the last price, or crossed by a newer row) are left
out, and everything is cleared on each new subscription."""

import asyncio
import contextlib
import ipaddress
import json
import re
import ssl
import urllib.error
import urllib.parse
from dataclasses import dataclass
from typing import Any

from pydantic import BaseModel, ConfigDict, Field, field_validator

from ....providers.stream import Connection
from ..types import BookSnapshot, FlowCapabilities
from .common import ConnectorSource, Feed, SourceError, Transports, number

TICKLE_S = 60.0
TIC_S = 25.0
ANSWER_TIMEOUT_S = 8.0
MAX_ROWS = 400


class IbkrConfig(BaseModel):
    model_config = ConfigDict(extra="forbid")

    gateway: str = Field("https://localhost:5000", title="Gateway address")
    account: str = Field("", title="Account (empty: the selected one)")
    trust_self_signed: bool = Field(False, title="Trust the gateway's self-signed certificate")
    take_over: bool = Field(
        False, title="Take over the session (logs out your other Interactive Brokers sessions)"
    )

    @field_validator("gateway")
    @classmethod
    def _gateway(cls, value: str) -> str:
        wrong = ValueError("The gateway address must look like https://localhost:5000")
        try:
            parts = urllib.parse.urlsplit(value)
            port = parts.port
        except ValueError:
            raise wrong from None
        host = parts.hostname or ""
        if (
            parts.scheme != "https"
            or not re.fullmatch(r"[A-Za-z0-9_.-]+|[0-9A-Fa-f:]+", host)
            or "@" in parts.netloc
            or parts.path not in ("", "/")
            or parts.query
            or parts.fragment
            or (port is not None and port < 1024 and port != 443)
        ):
            raise wrong
        return value.rstrip("/")

    @field_validator("account")
    @classmethod
    def _account(cls, value: str) -> str:
        if not re.fullmatch(r"[A-Za-z0-9]{0,16}", value):
            raise ValueError("An account looks like U1234567")
        return value.upper()


def local_address(text: str) -> bool:
    """Loopback or private network: where a gateway of one's own can be. Not link-local
    (cloud metadata services live there)."""
    try:
        address = ipaddress.ip_address(text.split("%")[0])
    except ValueError:
        return False
    address = getattr(address, "ipv4_mapped", None) or address
    if address.is_unspecified or address.is_link_local or address.is_multicast:
        return False
    return address.is_loopback or address.is_private


@dataclass
class Route:
    """The checked way to the gateway: whether to verify its certificate, and the addresses
    that passed the check. Every connection goes to one of these, never to a new lookup."""

    verify: bool
    addresses: list[str]


class Ladder:
    """The rows of the depth ladder, by row index."""

    def __init__(self) -> None:
        #: row -> (order of arrival, price, bid size, ask size)
        self.rows: dict[int, tuple[int, float, float | None, float | None]] = {}
        self.last: float | None = None
        self._seq = 0

    def apply(self, data: list[Any]) -> None:
        for row in data:
            if not isinstance(row, dict) or not isinstance(row.get("row"), int):
                continue
            index = row["row"]
            text = str(row.get("price", ""))
            price = number(text.rpartition("@")[2])
            if not price or not 0 <= index < MAX_ROWS:
                self.rows.pop(index, None)
                continue
            self._seq += 1
            if row.get("focus") == 1:
                self.last = price
            self.rows[index] = (self._seq, price, number(row.get("bid")), number(row.get("ask")))

    def book(self) -> BookSnapshot:
        bids: dict[float, float] = {}
        asks: dict[float, float] = {}
        best_bid, best_ask = 0.0, float("inf")
        # Newest rows first: an older one that crosses them is out of date.
        for _, price, bid, ask in sorted(self.rows.values(), reverse=True):
            if price in bids or price in asks:
                continue
            if bid and price < best_ask and (self.last is None or price <= self.last):
                bids[price] = bid
                best_bid = max(best_bid, price)
            elif ask and price > best_bid and (self.last is None or price >= self.last):
                asks[price] = ask
                best_ask = min(best_ask, price)
        return BookSnapshot(bids=list(bids.items()), asks=list(asks.items()))


class Ibkr(ConnectorSource):
    id = "ibkr"
    name = "Interactive Brokers"
    description = "Depth through your own Client Portal Gateway. One order book at a time."
    terms = "Interactive Brokers market data is licensed to the account holder only."
    capabilities = FlowCapabilities(depth=True, trades=False)
    config_model = IbkrConfig
    #: Changing one of these makes the editor the owner (`service`).
    credential_fields = ("gateway", "account")
    config: IbkrConfig
    alive_s = 12.0
    lost_s = 15.0

    def __init__(self, config: BaseModel, transports: Transports) -> None:
        super().__init__(config, transports)
        self._ladder: str | None = None  # the symbol holding the one ladder
        self._cookie = ""

    def no_depth_reason(self) -> str:
        return (
            "No order book has arrived. Check that your Interactive Brokers account has a market "
            "depth (Level 2) subscription for this symbol."
        )

    async def test(self) -> dict[str, Any]:
        holder = self._ladder
        if holder is None or self.streaming_symbol() is not None:
            return await super().test()
        # A second ladder would take the first one's place: answer from what it knows.
        if (problem := self.problem(holder)) is not None:
            return {"ok": False, "symbol": holder, "code": "error", "error": problem[1]}
        if not self.t.market_open(self.t.now()):
            return {
                "ok": True,
                "symbol": holder,
                "code": "market_closed",
                "error": "Connected. The market is closed, so no order book arrived.",
            }
        return {
            "ok": False,
            "symbol": holder,
            "code": "in_use",
            "error": f"The one order book is in use for {holder}. Try again in a moment.",
        }

    # -- the gateway -------------------------------------------------------

    async def _trust(self) -> Route:
        """Check the gateway address before anything is sent."""
        host = urllib.parse.urlsplit(self.config.gateway).hostname or ""
        try:
            addresses = await asyncio.to_thread(self.t.resolve, host)
        except OSError:
            raise SourceError("The gateway cannot be found.", code="unreachable") from None
        if not addresses or not all(local_address(a) for a in addresses):
            raise SourceError(
                "The gateway must be on this computer or your private network.",
                fatal=True,
                code="bad_gateway",
            )
        # IPv4 first: the gateway may not listen on ::1.
        ordered = sorted(dict.fromkeys(addresses), key=lambda a: ":" in a)
        return Route(not self.config.trust_self_signed, ordered)

    async def _send(
        self, route: Route, url: str, headers: dict[str, str], data: bytes | None
    ) -> tuple[int, Any, bytes]:
        """To the first checked address that accepts, which then stays in front."""
        refused: OSError = ConnectionRefusedError()
        for address in list(route.addresses):
            try:
                answer = await asyncio.to_thread(
                    self.t.send, url, headers, 5.0, data, route.verify, address
                )
            except ConnectionRefusedError as exc:
                refused = exc
                continue
            route.addresses.remove(address)
            route.addresses.insert(0, address)
            return answer
        raise refused

    async def _call(
        self, route: Route, path: str, body: dict[str, Any] | None = None, post: bool = False
    ) -> Any:
        url = f"{self.config.gateway}/v1/api{path}"
        headers = {"Accept": "application/json", "Content-Type": "application/json"}
        if self._cookie:
            headers["Cookie"] = self._cookie
        data = json.dumps(body).encode() if body is not None else (b"" if post else None)
        try:
            status, _, raw = await self._send(route, url, headers, data)
        except OSError as exc:
            reason = getattr(exc, "reason", exc) if isinstance(exc, urllib.error.URLError) else exc
            if isinstance(reason, ssl.SSLCertVerificationError):
                raise _certificate() from None
            raise _unreachable() from None
        if status == 401:
            raise _log_in()
        if status == 429:
            raise _limited()
        try:
            answer = json.loads(raw)
        except ValueError:
            answer = None
        if status != 200 or answer is None:
            if isinstance(answer, dict) and "error" in answer:
                raise _refusal(str(answer["error"]))
            raise _unreachable()
        return answer

    async def _login(self, route: Route) -> str:
        """An authenticated brokerage session; the account to use."""
        status = await self._call(route, "/iserver/auth/status", post=True)
        if not _flag(status, "authenticated"):
            await self._call(
                route,
                "/iserver/auth/ssodh/init",
                {"publish": True, "compete": self.config.take_over},
            )
            status = await self._call(route, "/iserver/auth/status", post=True)
        if not _flag(status, "authenticated"):
            if _flag(status, "competing") and not self.config.take_over:
                raise SourceError(
                    "Another Interactive Brokers session is active. Log out of it, or turn on "
                    "taking over the session.",
                    code="competing",
                )
            raise _log_in()
        accounts = await self._call(route, "/iserver/accounts")
        known = accounts.get("accounts") if isinstance(accounts, dict) else None
        if not isinstance(known, list) or not known:
            raise _log_in()
        wanted = self.config.account
        if wanted and wanted not in known:
            raise SourceError(
                "That account is not part of the gateway's login.", fatal=True, code="account"
            )
        account = wanted or str(accounts.get("selectedAccount") or known[0])
        if not re.fullmatch(r"[A-Za-z0-9]{1,16}", account):
            raise SourceError("The gateway gave an unexpected account.", code="bad_answer")
        return account

    async def _contract(self, route: Route, symbol: str) -> int:
        name = symbol.replace("-", " ").replace(".", " ")
        query = urllib.parse.urlencode({"symbols": name}, quote_via=urllib.parse.quote)
        answer = await self._call(route, f"/trsrv/stocks?{query}")
        for company in (answer.get(name) if isinstance(answer, dict) else None) or []:
            if not isinstance(company, dict) or company.get("assetClass") != "STK":
                continue
            for contract in company.get("contracts") or []:
                us = isinstance(contract, dict) and contract.get("isUS")
                if us and isinstance(conid := contract.get("conid"), int):
                    return conid
        raise SourceError(
            "Interactive Brokers does not know this as a US stock.", fatal=True, code="symbol"
        )

    async def _tickle(self, route: Route) -> str:
        answer = await self._call(route, "/tickle", post=True)
        session = answer.get("session") if isinstance(answer, dict) else None
        if not isinstance(session, str) or not re.fullmatch(r"[A-Za-z0-9_-]{1,128}", session):
            raise _log_in()
        status = (answer.get("iserver") or {}).get("authStatus") or {}
        if status.get("authenticated") is False:
            raise _log_in()
        return session

    async def _keep_alive(self, route: Route, conn: Connection) -> None:
        since = 0.0
        while True:
            await asyncio.sleep(TIC_S)
            await conn.send("tic")
            since += TIC_S
            if since >= TICKLE_S:
                since = 0.0
                await self._tickle(route)

    # -- one feed ----------------------------------------------------------

    async def _read(self, feed: Feed) -> None:
        while self._ladder is not None:
            self._problems[feed.symbol] = (
                False,
                # Not named: the other symbol may be another user's.
                "Interactive Brokers gives one order book at a time, and it is in use for "
                "another symbol.",
            )
            await self.pause(feed, self.t.tick_s)
        self._ladder = feed.symbol
        try:
            await self._ladder_stream(feed)
        finally:
            self._ladder = None

    async def _ladder_stream(self, feed: Feed) -> None:
        route = await self._trust()
        account = await self._login(route)
        conid = await self._contract(route, feed.symbol)
        session = await self._tickle(route)
        url = "wss://" + urllib.parse.urlsplit(self.config.gateway).netloc + "/v1/api/ws"
        cookie = f"api={json.dumps({'session': session}, separators=(',', ':'))}"
        try:
            conn = await self.t.ws_connect(
                url, {"Cookie": cookie}, route.verify, route.addresses[0]
            )
        except ssl.SSLCertVerificationError:
            raise _certificate() from None
        except Exception as exc:
            if getattr(getattr(exc, "response", None), "status_code", None) == 429:
                raise _limited() from None
            raise _unreachable() from None
        keep = None
        ladder = Ladder()
        try:
            while True:
                message = await self._receive(feed, conn, ANSWER_TIMEOUT_S)
                if _authenticated(message) is True:
                    break
            await conn.send(f"sbd+{account}+{conid}")
            feed.ready()
            keep = asyncio.create_task(self._keep_alive(route, conn))
            prefix = f"sbd+{account}+{conid}"
            while True:
                if keep.done() and (error := keep.exception()) is not None:
                    raise error
                message = await self._receive(feed, conn, self.lost_s)
                topic = str(message.get("topic", ""))
                if topic == "error" or "error" in message:
                    raise _refusal(str(message.get("error") or message.get("message") or ""))
                if _authenticated(message) is False:
                    raise _log_in()
                data = message.get("data")
                if (topic == prefix or topic.startswith(prefix + "+")) and isinstance(data, list):
                    ladder.apply(data)
                    feed.book(ladder.book())
        finally:
            if keep is not None:
                keep.cancel()
                await asyncio.gather(keep, return_exceptions=True)
            with contextlib.suppress(Exception):
                async with asyncio.timeout(1):
                    await conn.send(f"ubd+{account}")
            with contextlib.suppress(Exception):
                await conn.close()

    async def _receive(self, feed: Feed, conn: Connection, wait_s: float) -> dict[str, Any]:
        try:
            async with asyncio.timeout(wait_s):
                raw = await conn.recv()
        except TimeoutError:
            raise SourceError(
                "The gateway stopped answering. Reconnecting.", code="silent"
            ) from None
        except Exception:
            raise SourceError(
                "The gateway closed the stream. Reconnecting.", code="closed"
            ) from None
        try:
            message = json.loads(raw)
        except ValueError:
            return {}  # not a sign of life: a gateway that only sends noise counts as silent
        if not isinstance(message, dict):
            return {}
        feed.last_rx = self.t.clock()
        if message.get("topic") == "system":
            feed.sink.heartbeat()
        return message


def _flag(answer: Any, name: str) -> bool:
    return isinstance(answer, dict) and answer.get(name) is True


def _authenticated(message: dict[str, Any]) -> bool | None:
    args = message.get("args")
    if message.get("topic") != "sts" or not isinstance(args, dict):
        return None
    value = args.get("authenticated")
    return value if isinstance(value, bool) else None


def _log_in() -> SourceError:
    return SourceError(
        "Log in to your Client Portal Gateway in the browser, on the computer it runs on.",
        code="login_needed",
    )


def _limited() -> SourceError:
    return SourceError(
        "Interactive Brokers is limiting requests. Trying again in 15 minutes.",
        code="limit",
        cooldown_s=900.0,
    )


def _unreachable() -> SourceError:
    return SourceError("The gateway cannot be reached. Is it running?", code="unreachable")


def _certificate() -> SourceError:
    return SourceError(
        "The gateway's certificate is not trusted. If this is your own gateway, turn on "
        "trusting its certificate.",
        code="certificate",
    )


def _refusal(text: str) -> SourceError:
    lower = text.lower()
    if any(word in lower for word in ("subscri", "permission", "entitle", "not allowed")):
        return SourceError(
            "Interactive Brokers refused the depth data. Check that your account has a market "
            "depth (Level 2) subscription.",
            fatal=True,
            code="entitlement",
        )
    if any(word in lower for word in ("exceed", "maximum", "already", "limit")):
        return SourceError(
            "Interactive Brokers' limit of order books is reached. Close others that are open.",
            code="in_use",
            cooldown_s=30.0,
        )
    if "not authenticated" in lower or "no bridge" in lower:
        return _log_in()
    return SourceError("The gateway reported an error. Reconnecting.", code="upstream")
