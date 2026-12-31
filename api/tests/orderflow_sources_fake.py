"""Fake Databento, Interactive Brokers, Schwab and TradeStation for the stock source tests,
plugged in as `Transports`. No network.

These fakes encode OUR READING OF THE DOCUMENTATION. None of them has been checked against a
live account, so a test passing here does not show that the real service behaves this way."""

import asyncio
import hashlib
import json
import urllib.parse
from collections.abc import AsyncIterator, Mapping, Sequence
from typing import Any

from ws_fake import FakeConn

from tickerglass_api.services.orderflow.sources.common import Transports
from tickerglass_api.services.orderflow.types import BookSnapshot, Trade

#: Every secret the fakes know; none may show up in a response or a log.
DB_KEY = "db-KEYSECRET0123456789abcdefABCDE"
SECRETS = {
    "app_key": "APPKEYSECRET1234",
    "app_secret": "APPSECRETSECRET1234",
    "api_key": "TSKEYSECRET1234",
    "api_secret": "TSSECRETSECRET1234",
}
CODE = "CODESECRET@"
ACCESS = "ACCESSSECRET"
REFRESH = "REFRESHSECRET"
SESSION = "SESSIONSECRET"
ALL_SECRETS = (DB_KEY, *SECRETS.values(), "CODESECRET", ACCESS, REFRESH, SESSION)


class Sink:
    def __init__(self) -> None:
        self.books: list[BookSnapshot] = []
        self.ticks: list[Trade] = []
        self.beats = 0

    def book(self, snapshot: BookSnapshot) -> None:
        self.books.append(snapshot)

    def trades(self, trades: Sequence[Trade]) -> None:
        self.ticks.extend(trades)

    def heartbeat(self) -> None:
        self.beats += 1


class MemoryTokens:
    def __init__(self, tokens: dict[str, Any] | None = None) -> None:
        self.tokens = tokens
        self.writes = 0

    def read(self) -> dict[str, Any] | None:
        return self.tokens

    def write(self, tokens: dict[str, Any]) -> None:
        self.writes += 1
        self.tokens = tokens


class AutoConn(FakeConn):
    """A `FakeConn` that answers what is sent."""

    def __init__(self, answer: Any) -> None:
        super().__init__()
        self._answer = answer

    async def send(self, message: str) -> None:
        await super().send(message)
        self._answer(self, message)


# ------------------------------------------------------------------- Databento


def mbp(action: str = "A", side: str = "N", price: float = 0.0, size: int = 0) -> dict[str, Any]:
    empty = {"bid_px": str(2**63 - 1), "ask_px": str(2**63 - 1), "bid_sz": 0, "ask_sz": 0}
    top = {
        "bid_px": "189990000000",
        "ask_px": "190010000000",
        "bid_sz": 300,
        "ask_sz": 200,
    }
    return {
        "ts_recv": "1767200000000000000",
        "hd": {"ts_event": "1767200000123000000", "rtype": 10, "instrument_id": 323},
        "action": action,
        "side": side,
        "price": str(int(price * 1e9)),
        "size": size,
        "sequence": 1,
        "levels": [top, empty],
    }


class Gateway:
    """One fake live gateway; a new session per dial."""

    def __init__(self) -> None:
        self.key = DB_KEY
        self.records: list[Any] = [
            mbp(),
            mbp("T", "B", 190.01, 5),
            mbp("T", "A", 189.99, 7),
            mbp("T", "N", 190.0, 9),
        ]
        self.auth_error = ""
        self.subscribe_error: dict[str, Any] | None = None
        self.silent = False
        self.hosts: list[tuple[str, int]] = []
        self.lines: list[str] = []
        self.readers: list[asyncio.StreamReader] = []

    async def dial(self, host: str, port: int) -> tuple[Any, Any]:
        self.hosts.append((host, port))
        reader = asyncio.StreamReader()
        self.readers.append(reader)
        reader.feed_data(b"lsg_version=0.2.0\ncram=CHALLENGE\n")
        gateway = self

        class Writer:
            def write(self, data: bytes) -> None:
                gateway._line(reader, data.decode().strip())

            async def drain(self) -> None:
                pass

            def close(self) -> None:
                pass

        return reader, Writer()

    def _line(self, reader: asyncio.StreamReader, line: str) -> None:
        self.lines.append(line)
        if line.startswith("auth="):
            digest = hashlib.sha256(f"CHALLENGE|{self.key}".encode()).hexdigest()
            good = line.startswith(f"auth={digest}-{self.key[-5:]}|")
            if good and not self.auth_error:
                reader.feed_data(b"success=1|session_id=1\n")
            else:
                text = self.auth_error or "Authentication failed."
                reader.feed_data(f"success=0|error={text}\n".encode())
        elif line.startswith("start_session") and not self.silent:
            if self.subscribe_error:
                self.push(reader, self.subscribe_error)
                return
            reader.feed_data(b'{"version":3,"dataset":"XNAS.ITCH"}\nnot json\n')
            self.push(reader, {"hd": {"rtype": 23}, "msg": "Heartbeat", "code": 0})
            for record in self.records:
                self.push(reader, record)

    def push(self, reader: asyncio.StreamReader, record: Any) -> None:
        reader.feed_data(json.dumps(record).encode() + b"\n")


# --------------------------------------------------- HTTP: tokens, REST, stream


class Stream:
    def __init__(self, status: int, chunks: Sequence[bytes], end: bool) -> None:
        self.status = status
        self._chunks = list(chunks)
        self._end = end
        self.closed = False

    async def chunks(self) -> AsyncIterator[bytes]:
        for chunk in self._chunks:
            yield chunk
        if not self._end:
            await asyncio.Event().wait()

    async def close(self) -> None:
        self.closed = True


def ts_book(bid: str = "189.99", size: str = "300") -> dict[str, Any]:
    return {
        "Bids": [{"Side": "Bid", "Price": bid, "TotalSize": size}],
        "Asks": [{"Side": "Ask", "Price": "190.01", "TotalSize": "200"}],
    }


class Brokers:
    """TradeStation, Schwab and the Interactive Brokers gateway in one object."""

    def __init__(self) -> None:
        #: (url, headers, body) of every request.
        self.requests: list[tuple[str, dict[str, str], str]] = []
        self.issued = 0
        self.expires_in = 1800
        self.token_status = 200
        self.rotate = False
        self.reject_access = False
        # TradeStation
        self.stream_status = 200
        self.stream_messages: list[Any] = [{"Heartbeat": 1}, ts_book()]
        self.stream_end = False
        self.streams: list[Stream] = []
        # Schwab
        self.streamer_url = "wss://streamer-api.schwab.com/ws"
        self.exchange_name = "NASDAQ"
        self.login_code = 0
        self.book_service = "NASDAQ_BOOK"
        self.schwab: list[AutoConn] = []
        # Interactive Brokers
        self.authenticated = True
        self.competing = False
        self.ib_accounts = ["U1234567"]
        self.ib_rows: list[Any] = [
            {"row": 0, "focus": 0, "price": "189.99", "bid": "300"},
            {"row": 1, "focus": 1, "price": "5 @ 190.00"},
            {"row": 2, "focus": 0, "price": "190.01", "ask": "200"},
        ]
        self.ib_error = ""
        self.cert_error = False
        self.ib: list[AutoConn] = []
        self.verify: list[bool] = []
        #: The addresses gateway connections were pinned to.
        self.pinned: list[str] = []

    def send(
        self,
        url: str,
        headers: Mapping[str, str],
        timeout: float,
        data: bytes | None = None,
        verify: bool = True,
        address: str | None = None,
    ) -> tuple[int, Mapping[str, str], bytes]:
        if address is not None:
            self.pinned.append(address)
        body = (data or b"").decode()
        self.requests.append((url, dict(headers), body))
        parts = urllib.parse.urlsplit(url)
        status, answer = self._route(parts.path, body, headers, verify)
        return status, {}, json.dumps(answer).encode()

    def _route(
        self, path: str, body: str, headers: Mapping[str, str], verify: bool
    ) -> tuple[int, Any]:
        if path.endswith("/oauth/token"):
            if self.token_status != 200:
                return self.token_status, {"error": "invalid_grant", "leak": REFRESH}
            self.issued += 1
            form = dict(urllib.parse.parse_qsl(body))
            answer = {"access_token": f"{ACCESS}{self.issued}", "expires_in": self.expires_in}
            if form["grant_type"] == "authorization_code" or self.rotate:
                answer["refresh_token"] = f"{REFRESH}{self.issued}"
            return 200, answer
        if path.endswith("/userPreference"):
            info = {
                "streamerSocketUrl": self.streamer_url,
                "schwabClientCustomerId": "cust",
                "schwabClientCorrelId": "corr",
                "schwabClientChannel": "N9",
                "schwabClientFunctionId": "APIAPP",
            }
            return 200, {"streamerInfo": [info]}
        if path.endswith("/quotes"):
            symbol = urllib.parse.unquote(path.split("/")[-2])
            return 200, {symbol: {"reference": {"exchangeName": self.exchange_name}}}
        return self._gateway(path, body, verify)

    def _gateway(self, path: str, body: str, verify: bool) -> tuple[int, Any]:
        self.verify.append(verify)
        if self.cert_error and verify:
            import ssl

            raise ssl.SSLCertVerificationError("self signed")
        if path.endswith("/auth/status"):
            return 200, {"authenticated": self.authenticated, "competing": self.competing}
        if path.endswith("/ssodh/init"):
            return 200, {}
        if path.endswith("/accounts"):
            return 200, {"accounts": self.ib_accounts, "selectedAccount": self.ib_accounts[0]}
        if path.endswith("/trsrv/stocks"):
            contract = {"conid": 265598, "exchange": "NASDAQ", "isUS": True}
            company = [{"assetClass": "STK", "contracts": [contract]}]
            return 200, dict.fromkeys(("AAPL", "MSFT"), company)
        if path.endswith("/tickle"):
            return 200, {"session": SESSION, "iserver": {"authStatus": {"authenticated": True}}}
        return 404, {}

    async def open_stream(self, url: str, headers: Mapping[str, str]) -> Stream:
        self.requests.append((url, dict(headers), ""))
        status = self.stream_status
        if self.reject_access and headers["Authorization"] == f"Bearer {ACCESS}1":
            status = 401
        text = "".join(
            m if isinstance(m, str) else json.dumps(m) + "\n" for m in self.stream_messages
        ).encode()
        # Split mid-line, as a network does.
        chunks = [text[:7], text[7:]] if status == 200 else []
        stream = Stream(status, chunks, self.stream_end)
        self.streams.append(stream)
        return stream

    async def ws_connect(
        self,
        url: str,
        headers: Mapping[str, str],
        verify: bool = True,
        address: str | None = None,
    ) -> AutoConn:
        if address is not None:
            self.pinned.append(address)
        self.requests.append((url, dict(headers), ""))
        if "/v1/api/ws" in url:
            conn = AutoConn(self._ib_message)
            conn.feed(
                {"topic": "system", "success": "user"},
                {"topic": "sts", "args": {"authenticated": True}},
            )
            self.ib.append(conn)
        else:
            conn = AutoConn(self._schwab_message)
            self.schwab.append(conn)
        return conn

    def _ib_message(self, conn: AutoConn, message: str) -> None:
        if message.startswith("sbd+"):
            if self.ib_error:
                conn.feed({"topic": "error", "error": self.ib_error})
            elif self.ib_rows:
                conn.feed("not json", {"topic": message, "data": self.ib_rows})

    def _schwab_message(self, conn: AutoConn, message: str) -> None:
        for request in json.loads(message)["requests"]:
            command, service = request["command"], request["service"]
            code = self.login_code if command == "LOGIN" else 0
            conn.feed(
                {"response": [{"service": service, "command": command, "content": {"code": code}}]}
            )
            if command == "SUBS" and service == self.book_service:
                content = [
                    {
                        "key": key,
                        "1": 1767200000000,
                        "2": [{"0": 189.99, "1": 300, "2": 1, "3": []}],
                        "3": [{"0": 190.01, "1": 200, "2": 1, "3": []}],
                    }
                    for key in request["parameters"]["keys"].split(",")
                ]
                conn.feed({"notify": [{"heartbeat": "1"}]})
                conn.feed({"data": [{"service": service, "content": content}]})


def fake_transports(gateway: Gateway, brokers: Brokers, **changes: Any) -> Transports:
    options: dict[str, Any] = {
        "send": brokers.send,
        "open_stream": brokers.open_stream,
        "ws_connect": brokers.ws_connect,
        "dial": gateway.dial,
        "resolve": lambda host: {"localhost": ["127.0.0.1"], "evil.example": ["93.184.216.34"]}.get(
            host, [host]
        ),
        "market_open": lambda epoch: True,
        "tick_s": 0.01,
        "no_depth_s": 0.1,
        "test_timeout_s": 0.3,
    }
    return Transports(**{**options, **changes})
