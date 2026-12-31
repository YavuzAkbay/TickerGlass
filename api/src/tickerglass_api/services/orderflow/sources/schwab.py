"""Schwab: the streamer's NYSE_BOOK and NASDAQ_BOOK services, after a browser login.

Depth only. Schwab is taken to allow one streaming connection per user, so every symbol shares
one. Which of the two book services carries a symbol follows its listing; while that is unknown
the other is added after a few seconds and the first to deliver wins."""

import asyncio
import base64
import contextlib
import json
import urllib.parse
from typing import Any

from pydantic import BaseModel, ConfigDict, Field, SecretStr, field_validator

from ....providers.stream import Connection
from ..types import BookSnapshot, FlowCapabilities
from .common import Feed, SourceError, Transports, levels
from .oauth import OAuthSource, TokenStore

API = "https://api.schwabapi.com"
SERVICES = ("NASDAQ_BOOK", "NYSE_BOOK")
STREAM_HOSTS = (".schwab.com", ".schwabapi.com")
#: A refresh token lasts this long from the login; refreshing does not extend it.
LOGIN_S = 7 * 86400.0
#: When the other book service is tried.
OTHER_AFTER_S = 4.0
ANSWER_TIMEOUT_S = 8.0


class SchwabConfig(BaseModel):
    model_config = ConfigDict(extra="forbid")

    app_key: SecretStr = Field(title="App key")
    app_secret: SecretStr = Field(title="App secret")
    callback: str = Field("https://127.0.0.1", title="Callback address")

    @field_validator("callback")
    @classmethod
    def _callback(cls, value: str) -> str:
        parts = urllib.parse.urlsplit(value)
        if (
            parts.scheme != "https"
            or parts.hostname not in ("127.0.0.1", "localhost")
            or "@" in parts.netloc
            or parts.query
            or parts.fragment
        ):
            raise ValueError("The callback address must be like https://127.0.0.1")
        return value


class _Book:
    """What one symbol's streams need from the shared connection."""

    def __init__(self, symbol: str) -> None:
        self.symbol = symbol
        self.key = symbol.replace("-", "/").replace(".", "/")
        self.services: list[str] = []
        self.locked: str | None = None
        self.feeds: list[tuple[Feed, asyncio.Future[None]]] = []


class Schwab(OAuthSource):
    id = "schwab"
    name = "Schwab"
    description = "Depth from your Schwab brokerage account, through your own developer app."
    terms = "Schwab market data is for your own use under your developer agreement."
    capabilities = FlowCapabilities(depth=True, trades=False)
    config_model = SchwabConfig
    credential_fields = ("app_key", "app_secret", "callback")
    token_url = f"{API}/v1/oauth/token"
    authorize_base = f"{API}/v1/oauth/authorize"
    alive_s = 12.0
    lost_s = 35.0
    config: SchwabConfig

    def __init__(self, config: BaseModel, transports: Transports, tokens: TokenStore) -> None:
        super().__init__(config, transports, tokens)
        self._books: dict[str, _Book] = {}
        self._reader: asyncio.Task[None] | None = None
        self._conn: Connection | None = None
        self._ids: dict[str, str] = {}
        self._request_id = 0
        self._logged_in = False
        self._rejected = 0

    def keys(self) -> tuple[str, str]:
        return self.config.app_key.get_secret_value(), self.config.app_secret.get_secret_value()

    def callback(self) -> str:
        return self.config.callback

    def token_request(self, grant: dict[str, str]) -> tuple[dict[str, str], dict[str, str]]:
        basic = base64.b64encode(":".join(self.keys()).encode()).decode()
        return {"Authorization": f"Basic {basic}"}, grant

    def login_ends(self, previous: dict[str, Any] | None, answer: dict[str, Any]) -> float | None:
        if previous is not None:
            return previous.get("login_ends")
        return self.t.now() + LOGIN_S

    # -- one feed ----------------------------------------------------------

    async def _read(self, feed: Feed) -> None:
        book = self._books.get(feed.symbol)
        if book is None:
            book = self._books[feed.symbol] = _Book(feed.symbol)
        done: asyncio.Future[None] = asyncio.get_running_loop().create_future()
        entry = (feed, done)
        book.feeds.append(entry)
        other = None
        try:
            if not book.services:
                book.services = [await self._listing(book.key)]
            if self._reader is None or self._reader.done():
                self._reader = asyncio.create_task(self._connection(), name="flow-schwab")
            elif self._logged_in:
                await self._subscribe()
                feed.ready()
            other = asyncio.create_task(self._try_other(book))
            await done
        finally:
            if other is not None:
                other.cancel()
            book.feeds.remove(entry)
            if not book.feeds and self._books.get(feed.symbol) is book:
                del self._books[feed.symbol]
                await self._leave(book)

    async def _try_other(self, book: _Book) -> None:
        await asyncio.sleep(OTHER_AFTER_S)
        if book.locked is None and self.t.market_open(self.t.now()):
            book.services += [s for s in SERVICES if s not in book.services]
            with contextlib.suppress(Exception):
                await self._subscribe()

    async def _leave(self, book: _Book) -> None:
        reader = self._reader
        if not self._books:
            if reader is not None:
                self._reader = None
                reader.cancel()
                await asyncio.gather(reader, return_exceptions=True)
            return
        with contextlib.suppress(Exception):
            for service in book.services:
                await self._send(service, "UNSUBS", {"keys": book.key})

    async def _listing(self, key: str) -> str:
        """The book service of the symbol's listing exchange."""
        token = await self.access_token()
        url = f"{API}/marketdata/v1/{urllib.parse.quote(key, safe='')}/quotes?fields=reference"
        try:
            status, body = await asyncio.to_thread(self._get, url, token)
            row = body.get(key) or {}
            name = str((row.get("reference") or {}).get("exchangeName", "")).upper()
        except (SourceError, AttributeError):
            return SERVICES[0]
        if status == 200 and any(word in name for word in ("NYSE", "AMEX", "ARCA", "AMERICAN")):
            return "NYSE_BOOK"
        return "NASDAQ_BOOK"

    def _get(self, url: str, token: str) -> tuple[int, dict[str, Any]]:
        try:
            status, _, body = self.t.send(
                url,
                {"Authorization": f"Bearer {token}", "Accept": "application/json"},
                4.0,
                None,
            )
            data = json.loads(body) if body else {}
        except (OSError, ValueError):
            raise SourceError("Schwab cannot be reached.", code="unreachable") from None
        return status, data if isinstance(data, dict) else {}

    # -- the shared connection ---------------------------------------------

    async def _connection(self) -> None:
        try:
            await self._run_connection()
        except asyncio.CancelledError:
            raise
        except SourceError as error:
            self._end(error)
        except Exception:
            self._end(SourceError("Schwab cannot be reached.", code="unreachable"))
        finally:
            # Before anything is awaited: a stream starting now opens a new connection.
            if self._reader is asyncio.current_task():
                self._reader = None
            conn, self._conn, self._logged_in = self._conn, None, False
            if conn is not None:
                with contextlib.suppress(Exception):
                    await conn.close()

    def _end(self, error: SourceError) -> None:
        for book in self._books.values():
            for _, done in book.feeds:
                if not done.done():
                    done.set_exception(error)

    def _feeds(self) -> list[Feed]:
        return [feed for book in self._books.values() for feed, _ in book.feeds]

    async def _streamer(self, token: str) -> tuple[str, dict[str, str]]:
        url = f"{API}/trader/v1/userPreference"
        status, body = await asyncio.to_thread(self._get, url, token)
        if status == 401:
            token = await self.access_token(stale=token)
            status, body = await asyncio.to_thread(self._get, url, token)
        if status in (401, 403):
            raise SourceError(
                "Schwab refused access. Check that your app is approved for market data and "
                "trading, then log in again.",
                fatal=True,
                code="entitlement",
            )
        info = body.get("streamerInfo") if status == 200 else None
        row = info[0] if isinstance(info, list) and info and isinstance(info[0], dict) else None
        if row is None:
            raise SourceError("Schwab did not give the stream details.", code="bad_answer")
        address = str(row.get("streamerSocketUrl", ""))
        parts = urllib.parse.urlsplit(address)
        # The access token goes to this address: Schwab's own hosts only.
        if parts.scheme != "wss" or not (parts.hostname or "").endswith(STREAM_HOSTS):
            raise SourceError("Schwab gave an unexpected stream address.", code="bad_answer")
        return address, {k: str(v) for k, v in row.items()}

    async def _send(self, service: str, command: str, parameters: dict[str, str]) -> None:
        conn = self._conn
        if conn is None:
            return
        self._request_id += 1
        request = {
            "service": service,
            "requestid": str(self._request_id),
            "command": command,
            "SchwabClientCustomerId": self._ids.get("schwabClientCustomerId", ""),
            "SchwabClientCorrelId": self._ids.get("schwabClientCorrelId", ""),
            "parameters": parameters,
        }
        await conn.send(json.dumps({"requests": [request]}))

    async def _subscribe(self) -> None:
        """Send each service's whole key set (SUBS replaces it)."""
        for service in SERVICES:
            keys = [b.key for b in self._books.values() if service in b.services]
            if keys:
                await self._send(service, "SUBS", {"keys": ",".join(keys), "fields": "0,1,2,3"})

    async def _receive(self, wait_s: float) -> dict[str, Any]:
        assert self._conn is not None
        try:
            async with asyncio.timeout(wait_s):
                raw = await self._conn.recv()
        except TimeoutError:
            raise SourceError("Schwab stopped answering. Reconnecting.", code="silent") from None
        except Exception:
            raise SourceError("Schwab closed the stream. Reconnecting.", code="closed") from None
        try:
            message = json.loads(raw)
        except ValueError:
            raise SourceError(
                "Schwab sent data that could not be read. Reconnecting.", code="bad_frame"
            ) from None
        return message if isinstance(message, dict) else {}

    async def _run_connection(self) -> None:
        token = await self.access_token()
        address, ids = await self._streamer(token)
        token = await self.access_token()
        self._conn = await self.t.ws_connect(address, {}, True)
        self._ids = ids
        await self._send(
            "ADMIN",
            "LOGIN",
            {
                "Authorization": token,
                "SchwabClientChannel": ids.get("schwabClientChannel", ""),
                "SchwabClientFunctionId": ids.get("schwabClientFunctionId", ""),
            },
        )
        while True:
            answer = _login_answer(await self._receive(ANSWER_TIMEOUT_S))
            if answer is not None:
                break
        if answer != 0:
            self._rejected += 1
            if answer == 3 and self._rejected < 2:
                await self.access_token(stale=token)
                raise SourceError("Schwab refused the stream login. Trying again.", code="auth")
            raise SourceError(
                "Schwab refused the stream login. Log in again in Settings.",
                fatal=answer == 3,
                code="auth",
            )
        self._rejected = 0
        self._logged_in = True
        await self._subscribe()
        for feed in self._feeds():
            feed.ready()
        while True:
            self._message(await self._receive(self.lost_s))

    def _message(self, message: dict[str, Any]) -> None:
        for feed in self._feeds():
            feed.last_rx = self.t.clock()
        for response in _objects(message.get("response")):
            content = response.get("content")
            code = content.get("code") if isinstance(content, dict) else None
            if code == 12:
                raise SourceError(
                    "Schwab closed the stream: it allows one streaming connection per user. "
                    "Close other programs that use it.",
                    code="in_use",
                    cooldown_s=30.0,
                )
            if code == 3:
                raise SourceError("Schwab ended the stream login.", code="auth")
            if code in (11, 30):
                raise SourceError("Schwab interrupted the stream. Reconnecting.", code="upstream")
            if code == 19:
                raise SourceError(
                    "Schwab's limit of symbols is reached.", code="limit", cooldown_s=30.0
                )
        if message.get("notify"):
            for feed in self._feeds():
                feed.sink.heartbeat()
        for data in _objects(message.get("data")):
            service = data.get("service")
            if service not in SERVICES:
                continue
            for content in _objects(data.get("content")):
                self._publish(str(service), content)

    def _publish(self, service: str, content: dict[str, Any]) -> None:
        for book in list(self._books.values()):
            if book.key != content.get("key") or book.locked not in (None, service):
                continue
            if "2" not in content and "3" not in content:
                continue
            snapshot = BookSnapshot(
                bids=levels(content.get("2"), "0", "1"), asks=levels(content.get("3"), "0", "1")
            )
            if snapshot.bids or snapshot.asks:
                book.locked = service
                if service not in book.services:
                    book.services.append(service)
            for feed, _ in book.feeds:
                feed.book(snapshot)


def _objects(value: Any) -> list[dict[str, Any]]:
    return [v for v in value if isinstance(v, dict)] if isinstance(value, list) else []


def _login_answer(message: dict[str, Any]) -> int | None:
    for response in _objects(message.get("response")):
        if response.get("command") == "LOGIN":
            content = response.get("content")
            code = content.get("code") if isinstance(content, dict) else None
            return code if isinstance(code, int) else 9
    return None
