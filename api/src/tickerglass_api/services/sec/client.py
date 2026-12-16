"""HTTP client for SEC EDGAR (docs/sec.md): raw bytes (XML and JSON), a process-wide request
limiter and a back-off when SEC pushes back.

- Hosts: `www.sec.gov` and `data.sec.gov` over https only; redirects are never followed
  (`urllib_send`), so a response cannot send the User-Agent elsewhere.
- Fair access: SEC allows 10 requests/second; we keep to 8 across all threads.
- 429 / 403: SEC blocks clients that ignore its limits for a while. The client then makes no
  request until `Retry-After` (else 60 s) has passed and raises `UpstreamUnavailable`.
- Bodies are capped at 5 MB, also after gunzip. `download` streams big files (the 13F data sets)
  to disk instead, capped at 400 MB.
"""

import http.client
import json
import logging
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
import zlib
from collections.abc import Callable, Mapping
from pathlib import Path
from typing import Any, BinaryIO, cast

from ...metrics import upstream
from ...providers.base import ProviderError, UpstreamUnavailable
from ...providers.http import (
    _OPENER,
    DEFAULT_RETRY_AFTER_S,
    Send,
    _outcome,
    _retry_after,
    urllib_send,
)

log = logging.getLogger(__name__)

ALLOWED_HOSTS = frozenset({"www.sec.gov", "data.sec.gov"})
MAX_BODY_BYTES = 5 * 1024 * 1024
#: Largest file `SecClient.download` accepts (a 13F data set ZIP is about 100 MB).
MAX_DOWNLOAD_BYTES = 400 * 1024 * 1024
DOWNLOAD_CHUNK = 1024 * 1024
#: Requests per second across the process (SEC's limit is 10).
MAX_RATE = 8.0
TIMEOUT_S = 20.0
#: Longest back-off honoured, whatever `Retry-After` says.
MAX_BACKOFF_S = 15 * 60
PROVIDER = "sec"


#: (url, headers, timeout) -> (status, response headers, readable body). Like `Send`, but the body
#: is a stream the caller reads and closes. Raises `OSError` when no response arrived.
OpenStream = Callable[[str, Mapping[str, str], float], tuple[int, Mapping[str, str], BinaryIO]]


def urllib_open(
    url: str, headers: Mapping[str, str], timeout: float
) -> tuple[int, Mapping[str, str], BinaryIO]:
    """The default `OpenStream`: one GET through `urllib`, redirects not followed."""
    request = urllib.request.Request(url, headers=dict(headers), method="GET")
    try:
        resp = _OPENER.open(request, timeout=timeout)
        return resp.status, dict(resp.headers.items()), cast(BinaryIO, resp)
    except urllib.error.HTTPError as exc:
        return exc.code, dict(exc.headers.items()), cast(BinaryIO, exc)


class _Limiter:
    """Spaces requests at least `1 / rate` seconds apart, across threads."""

    def __init__(
        self,
        rate: float,
        clock: Callable[[], float] = time.monotonic,
        sleep: Callable[[float], None] = time.sleep,
    ) -> None:
        self._gap = 1.0 / rate
        self._clock = clock
        self._sleep = sleep
        self._lock = threading.Lock()
        self._next = 0.0
        self._blocked_until = 0.0

    def wait(self) -> None:
        """Block until a request may go out; `UpstreamUnavailable` while backed off."""
        with self._lock:
            now = self._clock()
            if now < self._blocked_until:
                left = int(self._blocked_until - now) + 1
                raise UpstreamUnavailable(f"SEC EDGAR asked us to slow down; retry in {left}s")
            start = max(now, self._next)
            self._next = start + self._gap
        if start > now:
            self._sleep(start - now)

    def blocked(self) -> bool:
        """Whether SEC asked us to slow down and the back-off has not ended."""
        with self._lock:
            return self._clock() < self._blocked_until

    def back_off(self, seconds: float) -> None:
        with self._lock:
            self._blocked_until = max(self._blocked_until, self._clock() + seconds)


#: Shared by every client in the process: SEC's limit is per source address, not per client.
_LIMITER = _Limiter(MAX_RATE)


def backing_off() -> bool:
    """Whether the process-wide limiter is in a back-off after SEC pushed back (429 / 403)."""
    return _LIMITER.blocked()


class LocalDiskError(ProviderError):
    """A download could not be written to disk (full, read-only): not SEC's fault."""


def _content_length(headers: Mapping[str, str]) -> int | None:
    try:
        value = int(headers["content-length"])
    except (KeyError, ValueError):
        return None
    return value if value >= 0 else None


def _gunzip(body: bytes) -> bytes:
    try:
        out = zlib.decompressobj(wbits=31).decompress(body, MAX_BODY_BYTES + 1)
    except (zlib.error, EOFError, OSError):
        raise ProviderError("SEC EDGAR: undecodable response") from None
    if len(out) > MAX_BODY_BYTES:
        raise ProviderError("SEC EDGAR: response too large")
    return out


class SecClient:
    def __init__(
        self,
        user_agent: Callable[[], str | None],
        *,
        send: Send = urllib_send,
        open_stream: OpenStream | None = None,
        limiter: _Limiter | None = None,
        timeout_s: float = TIMEOUT_S,
    ) -> None:
        self._user_agent = user_agent
        self._send = send
        self._open = open_stream or urllib_open
        self._limiter = limiter or _LIMITER
        self._timeout_s = timeout_s
        #: Requests this client has sent (the insider sweep paces itself by it).
        self.requests = 0

    def _prepare(self, url: str, accept: str, *, gzip: bool) -> tuple[Any, str, dict[str, str]]:
        """`(url parts, "host/path", request headers)`; `ProviderError` for a URL outside the
        allowlist or a missing User-Agent."""
        parts = urllib.parse.urlsplit(url)
        if parts.scheme != "https" or (parts.hostname or "") not in ALLOWED_HOSTS or parts.port:
            raise ProviderError("SEC EDGAR: host not allowed")
        where = f"{parts.hostname}{parts.path}"
        agent = self._user_agent()
        if not agent:
            raise ProviderError("SEC EDGAR: no User-Agent configured")
        headers = {"User-Agent": agent, "Accept": accept}
        if gzip:
            headers["Accept-Encoding"] = "gzip"
        return parts, where, headers

    def _judge(
        self,
        status: int,
        resp_headers: Mapping[str, str],
        parts: Any,
        where: str,
        *,
        record_ok: bool = True,
    ) -> None:
        """Back off on 429 / 403 and raise for every non-2xx status. `record_ok` False leaves the
        metric of a 2xx answer to the caller (a streamed body may still fail)."""
        if status in (429, 403):
            upstream.record(PROVIDER, "rate_limited")
            wait = min(
                MAX_BACKOFF_S,
                _retry_after(resp_headers)
                if "retry-after" in resp_headers
                else DEFAULT_RETRY_AFTER_S,
            )
            log.warning(
                "SEC EDGAR answered HTTP %s for %s: backing off %ss", status, parts.hostname, wait
            )
            self._limiter.back_off(wait)
            raise UpstreamUnavailable(f"{where}: HTTP {status}, backing off {wait}s")
        if record_ok or not 200 <= status < 300:
            upstream.record(PROVIDER, _outcome(status))
        if status >= 500:
            raise UpstreamUnavailable(f"{where}: HTTP {status}")
        if not 200 <= status < 300:
            raise ProviderError(f"{where}: HTTP {status}")

    def get_bytes(self, url: str) -> bytes:
        """The body of a 2xx answer. `ProviderError` for a URL outside the allowlist, a missing
        User-Agent, a bad status or an oversized body; `UpstreamUnavailable` when SEC is
        unreachable, answers 5xx, or is rate limiting us (429/403)."""
        parts, where, headers = self._prepare(
            url, "application/json, application/xml, text/xml, */*;q=0.1", gzip=True
        )
        self._limiter.wait()
        self.requests += 1
        try:
            status, resp_headers, body = self._send(url, headers, self._timeout_s)
        except ProviderError:
            upstream.record(PROVIDER, "error")
            raise
        except OSError as exc:
            upstream.record(PROVIDER, "unavailable")
            log.debug("request to %s failed: %s", where, type(exc).__name__)
            raise UpstreamUnavailable(f"{where}: {type(exc).__name__}") from None
        resp_headers = {k.lower(): v for k, v in resp_headers.items()}
        self._judge(status, resp_headers, parts, where)
        if len(body) > MAX_BODY_BYTES:
            raise ProviderError(f"{where}: response too large")
        if resp_headers.get("content-encoding", "").lower() == "gzip" or body[:2] == b"\x1f\x8b":
            body = _gunzip(body)
        return body

    def download(
        self,
        url: str,
        dest: Path,
        *,
        max_bytes: int = MAX_DOWNLOAD_BYTES,
        progress: Callable[[], None] | None = None,
    ) -> int:
        """Stream a 2xx answer to the file `dest` (never held in memory) and return its size.
        Same checks as `get_bytes`, no decompression; a body beyond `max_bytes` is refused and
        the partial file removed. `progress` is called after every chunk (a lease renewal)."""
        parts, where, headers = self._prepare(url, "application/zip, */*;q=0.1", gzip=False)
        self._limiter.wait()
        try:
            status, resp_headers, body = self._open(url, headers, self._timeout_s)
        except ProviderError:
            upstream.record(PROVIDER, "error")
            raise
        except OSError as exc:
            upstream.record(PROVIDER, "unavailable")
            raise UpstreamUnavailable(f"{where}: {type(exc).__name__}") from None
        total = 0
        try:
            lowered = {k.lower(): v for k, v in resp_headers.items()}
            self._judge(status, lowered, parts, where, record_ok=False)
            expected = _content_length(lowered)
            try:
                with dest.open("wb") as out:
                    while True:
                        try:
                            chunk = body.read(DOWNLOAD_CHUNK)
                        except (OSError, http.client.HTTPException) as exc:
                            # A broken connection or a truncated body: retry later.
                            upstream.record(PROVIDER, "unavailable")
                            raise UpstreamUnavailable(f"{where}: {type(exc).__name__}") from None
                        if not chunk:
                            break
                        total += len(chunk)
                        if total > max_bytes:
                            upstream.record(PROVIDER, "error")
                            raise ProviderError(f"{where}: download too large")
                        out.write(chunk)
                        if progress is not None:
                            progress()
            except OSError as exc:
                # Writing failed (read errors were handled above): the local disk.
                raise LocalDiskError(
                    f"not enough disk space or cannot write in {dest.parent} ({type(exc).__name__})"
                ) from None
            if expected is not None and total != expected:
                upstream.record(PROVIDER, "unavailable")
                raise UpstreamUnavailable(f"{where}: incomplete download ({total}/{expected})")
            upstream.record(PROVIDER, "ok")
        except BaseException:
            dest.unlink(missing_ok=True)
            raise
        finally:
            body.close()
        return total

    def get_json(self, url: str) -> Any:
        body = self.get_bytes(url)
        try:
            return json.loads(body)
        except ValueError:
            raise ProviderError("SEC EDGAR: response is not JSON") from None


__all__ = ["ALLOWED_HOSTS", "MAX_RATE", "OpenStream", "SecClient"]
