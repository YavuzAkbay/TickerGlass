"""The network of the stock connectors (stdlib and `websockets`): HTTPS requests, a streaming
GET, a WebSocket and a plain TCP connection. None follows a redirect."""

import asyncio
import contextlib
import http.client
import logging
import socket
import ssl
import urllib.error
import urllib.parse
import urllib.request
from collections.abc import AsyncIterator, Awaitable, Callable, Mapping
from typing import Any, Protocol

from .... import __version__
from ....providers.http import LOCAL_HOSTS, MAX_BODY_BYTES
from ....providers.stream import MAX_FRAME_BYTES, Connection

#: (url, headers, timeout, body, verify, address) -> (status, headers, body). Raises `OSError`.
#: `address`: the IP to connect to; the URL's host is still what `Host` and SNI name.
TlsSend = Callable[..., tuple[int, Mapping[str, str], bytes]]
CONNECT_TIMEOUT_S = 8.0
MAX_LINE_BYTES = 256 * 1024

#: websockets logs every frame at DEBUG, and frames carry tokens: never below INFO.
_ws_log = logging.getLogger("tickerglass.orderflow.ws")
_ws_log.setLevel(logging.INFO)


class Writer(Protocol):
    def write(self, data: bytes) -> None: ...

    async def drain(self) -> None: ...

    def close(self) -> None: ...


class Reader(Protocol):
    async def readline(self) -> bytes: ...


Dial = Callable[[str, int], Awaitable[tuple[Reader, Writer]]]


class HttpStream(Protocol):
    status: int

    def chunks(self) -> AsyncIterator[bytes]: ...

    async def close(self) -> None: ...


OpenStream = Callable[[str, Mapping[str, str]], Awaitable[HttpStream]]
WsConnect = Callable[..., Awaitable[Connection]]


def _context(verify: bool) -> ssl.SSLContext:
    context = ssl.create_default_context()
    if not verify:
        context.check_hostname = False
        context.verify_mode = ssl.CERT_NONE
    return context


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args: Any, **kwargs: Any) -> None:
        return None


class _Pinned(http.client.HTTPSConnection):
    """HTTPS to a given address under the URL's host name, so the name is not looked up again."""

    def __init__(
        self, host: str, port: int, address: str, context: ssl.SSLContext, timeout: float
    ) -> None:
        super().__init__(host, port, timeout=timeout, context=context)
        self._address, self._tls = address, context

    def connect(self) -> None:
        sock = socket.create_connection((self._address, self.port), self.timeout)
        try:
            self.sock = self._tls.wrap_socket(sock, server_hostname=self.host)
        except BaseException:
            sock.close()
            raise


def _pinned_send(
    url: str,
    headers: Mapping[str, str],
    timeout: float,
    data: bytes | None,
    verify: bool,
    address: str,
) -> tuple[int, Mapping[str, str], bytes]:
    parts = urllib.parse.urlsplit(url)
    if parts.scheme != "https" or not parts.hostname:
        raise ValueError("a pinned address needs an https URL")
    connection = _Pinned(parts.hostname, parts.port or 443, address, _context(verify), timeout)
    try:
        connection.request(
            "GET" if data is None else "POST",
            (parts.path or "/") + (f"?{parts.query}" if parts.query else ""),
            body=data,
            headers={"User-Agent": f"TickerGlass/{__version__}", **headers},
        )
        resp = connection.getresponse()  # never follows a redirect
        return resp.status, dict(resp.headers), resp.read(MAX_BODY_BYTES)
    except http.client.HTTPException:
        raise OSError("bad HTTP answer") from None
    finally:
        connection.close()


def tls_send(
    url: str,
    headers: Mapping[str, str],
    timeout: float,
    data: bytes | None = None,
    verify: bool = True,
    address: str | None = None,
) -> tuple[int, Mapping[str, str], bytes]:
    if address is not None:
        return _pinned_send(url, headers, timeout, data, verify, address)
    handlers: list[urllib.request.BaseHandler] = [
        _NoRedirect(),
        urllib.request.HTTPSHandler(context=_context(verify)),
    ]
    if not verify or (urllib.parse.urlsplit(url).hostname or "") in LOCAL_HOSTS:
        handlers.append(urllib.request.ProxyHandler({}))  # a gateway of our own: no proxy
    request = urllib.request.Request(
        url,
        data=data,
        headers={"User-Agent": f"TickerGlass/{__version__}", **headers},
        method="GET" if data is None else "POST",
    )
    try:
        with urllib.request.build_opener(*handlers).open(request, timeout=timeout) as resp:
            return resp.status, dict(resp.headers), resp.read(MAX_BODY_BYTES)
    except urllib.error.HTTPError as exc:
        try:
            body = exc.read(MAX_BODY_BYTES)
        except OSError:
            body = b""
        return exc.code, dict(exc.headers or {}), body


async def ws_connect(
    url: str, headers: Mapping[str, str], verify: bool = True, address: str | None = None
) -> Connection:
    from websockets.asyncio.client import connect

    class NoRedirect(connect):
        def process_redirect(self, exc: Exception) -> Exception | str:
            return exc

    options: dict[str, Any] = {}
    if url.startswith("wss://"):
        options["ssl"] = _context(verify)
    if not verify or address is not None:
        options["proxy"] = None  # a gateway of our own
    if address is not None:
        # The TCP destination only: `Host` and SNI stay the URL's host.
        options["host"] = address
        options["port"] = urllib.parse.urlsplit(url).port or (443 if "ssl" in options else 80)
    conn: Connection = await NoRedirect(
        url,
        additional_headers=dict(headers) or None,
        user_agent_header=f"TickerGlass/{__version__}",
        open_timeout=CONNECT_TIMEOUT_S,
        close_timeout=2.0,
        max_size=MAX_FRAME_BYTES,
        logger=_ws_log,
        **options,
    )
    return conn


async def dial(host: str, port: int) -> tuple[Reader, Writer]:
    async with asyncio.timeout(CONNECT_TIMEOUT_S):
        return await asyncio.open_connection(host, port, limit=MAX_LINE_BYTES)


class _Stream:
    def __init__(
        self,
        status: int,
        headers: Mapping[str, str],
        reader: asyncio.StreamReader,
        writer: asyncio.StreamWriter,
    ) -> None:
        self.status = status
        self._headers = headers
        self._reader = reader
        self._writer = writer

    async def chunks(self) -> AsyncIterator[bytes]:
        if "chunked" not in self._headers.get("transfer-encoding", "").lower():
            while data := await self._reader.read(65536):
                yield data
            return
        while True:
            size = int((await self._reader.readline()).split(b";")[0].strip(), 16)
            if size == 0:
                return
            if size > MAX_FRAME_BYTES:
                raise OSError("chunk too large")
            yield await self._reader.readexactly(size)
            await self._reader.readexactly(2)

    async def close(self) -> None:
        self._writer.close()
        with contextlib.suppress(Exception):
            async with asyncio.timeout(1):
                await self._writer.wait_closed()


async def open_stream(url: str, headers: Mapping[str, str]) -> HttpStream:
    """A GET whose body is read as it arrives. Plain http only to this machine."""
    parts = urllib.parse.urlsplit(url)
    host = parts.hostname or ""
    secure = parts.scheme == "https"
    if not host or (not secure and host not in LOCAL_HOSTS):
        raise ValueError("the stream address must be https")
    async with asyncio.timeout(CONNECT_TIMEOUT_S):
        reader, writer = await asyncio.open_connection(
            host,
            parts.port or (443 if secure else 80),
            ssl=_context(True) if secure else None,
            limit=MAX_LINE_BYTES,
        )
        try:
            target = (parts.path or "/") + (f"?{parts.query}" if parts.query else "")
            lines = [
                f"GET {target} HTTP/1.1",
                f"Host: {parts.netloc}",
                f"User-Agent: TickerGlass/{__version__}",
                "Connection: close",
                *[f"{k}: {v}" for k, v in headers.items()],
            ]
            if any("\r" in line or "\n" in line for line in lines):
                raise ValueError("line break in a request header")
            writer.write(("\r\n".join(lines) + "\r\n\r\n").encode("latin-1"))
            await writer.drain()
            status = int((await reader.readline()).split()[1])
            received: dict[str, str] = {}
            while (line := await reader.readline()).strip():
                name, _, value = line.decode("latin-1").partition(":")
                received[name.strip().lower()] = value.strip()
        except IndexError:
            writer.close()
            raise OSError("no HTTP answer") from None
        except BaseException:
            writer.close()
            raise
    return _Stream(status, received, reader, writer)
