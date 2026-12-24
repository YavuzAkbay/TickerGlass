"""HTTP client of the statistics agencies: https only, listed hosts only, redirects never
followed (`urllib_send`), bodies capped. The User-Agent names the app and nothing else."""

import logging
import time
import urllib.parse
from collections.abc import Callable, Mapping

from ... import __version__
from ...metrics import upstream
from ...providers.base import ProviderError, RateLimited, UpstreamUnavailable
from ...providers.http import Send, _outcome, _retry_after, urllib_send
from .agency import Request
from .catalogue import SOURCES
from .gate import SourceGate

log = logging.getLogger(__name__)

ALLOWED_HOSTS = frozenset(s.host for s in SOURCES.values())
MAX_BODY_BYTES = 10 * 1024 * 1024
PROVIDER = "official"
#: Eurostat answers some first requests for a series with HTTP 500 and the next one normally.
RETRY_WAITS_S = (1.5, 4.0)


#: Like `Send`, with a body to post.
Post = Callable[[str, Mapping[str, str], float, bytes], tuple[int, Mapping[str, str], bytes]]


class OfficialClient:
    def __init__(
        self,
        *,
        send: Send = urllib_send,
        post: Post = urllib_send,
        retry_waits_s: tuple[float, ...] = RETRY_WAITS_S,
    ) -> None:
        self.send = send
        self.post = post
        self._retry_waits_s = retry_waits_s

    def fetch(self, request: Request, gate: SourceGate, timeout_s: float) -> bytes:
        """The body of a 2xx answer, within the limits of `gate`, which learns the outcome. An
        HTTP 500 is tried again shortly, every try counted; a refusal never is."""
        for wait in self._retry_waits_s:
            body = self._try(request, gate, timeout_s, last=False)
            if body is not None:
                return body
            time.sleep(wait)
        body = self._try(request, gate, timeout_s, last=True)
        assert body is not None  # the last try raises instead
        return body

    def _try(
        self, request: Request, gate: SourceGate, timeout_s: float, *, last: bool
    ) -> bytes | None:
        """One request; None after an HTTP 500 that is worth another try."""
        parts = urllib.parse.urlsplit(request.url)
        if parts.scheme != "https" or (parts.hostname or "") not in ALLOWED_HOSTS or parts.port:
            raise ProviderError("official statistics: host not allowed")
        host = parts.hostname
        gate.acquire()
        headers = {"User-Agent": f"TickerGlass/{__version__}", "Accept": "*/*"}
        if request.body is not None:
            headers["Content-Type"] = "application/json"
        try:
            status, resp_headers, body = (
                self.send(request.url, headers, timeout_s)
                if request.body is None
                else self.post(request.url, headers, timeout_s, request.body)
            )
        except ProviderError as exc:
            upstream.record(PROVIDER, "error")
            gate.failed(str(exc))
            raise
        except OSError as exc:
            upstream.record(PROVIDER, "unavailable")
            gate.unavailable()
            log.debug("request to %s failed: %s", host, type(exc).__name__)
            raise UpstreamUnavailable(f"{host}: {type(exc).__name__}") from None
        upstream.record(PROVIDER, _outcome(status))
        if status == 429:
            hint = _retry_after(resp_headers) if "retry-after" in resp_headers else None
            raise RateLimited(f"{host}: HTTP 429", gate.rate_limited(hint))
        if status == 403:
            raise RateLimited(f"{host}: HTTP 403", gate.refused())
        if status == 500 and not last:
            return None
        if status >= 500:
            gate.unavailable()
            raise UpstreamUnavailable(f"{host}: HTTP {status}")
        if not 200 <= status < 300 or len(body) > MAX_BODY_BYTES:
            reason = "answer too large" if 200 <= status < 300 else f"HTTP {status}"
            gate.failed(f"{host}: {reason}")
            raise ProviderError(f"{host}: {reason}")
        return body
