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
from .agency import Answer, Request
from .catalogue import SOURCES
from .gate import SourceGate

log = logging.getLogger(__name__)

ALLOWED_HOSTS = frozenset(s.host for s in SOURCES.values())
MAX_BODY_BYTES = 10 * 1024 * 1024
PROVIDER = "official"
#: Longest validator kept (`official_series.validator`, with the version in front).
MAX_VALIDATOR = 200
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

    def fetch(
        self, request: Request, gate: SourceGate, timeout_s: float, validator: str = ""
    ) -> Answer:
        """A 2xx answer, within the limits of `gate`, which learns the outcome. With the
        `validator` of an earlier answer the agency may say that nothing changed. An
        HTTP 500 is tried again shortly, every try counted; a refusal never is."""
        for wait in self._retry_waits_s:
            answer = self._try(request, gate, timeout_s, validator, last=False)
            if answer is not None:
                return answer
            time.sleep(wait)
        answer = self._try(request, gate, timeout_s, validator, last=True)
        assert answer is not None  # the last try raises instead
        return answer

    def _try(
        self, request: Request, gate: SourceGate, timeout_s: float, validator: str, *, last: bool
    ) -> Answer | None:
        """One request; None after an HTTP 500 that is worth another try."""
        parts = urllib.parse.urlsplit(request.url)
        if parts.scheme != "https" or (parts.hostname or "") not in ALLOWED_HOSTS or parts.port:
            raise ProviderError("official statistics: host not allowed")
        host = parts.hostname
        gate.acquire()
        headers = {"User-Agent": f"TickerGlass/{__version__}", "Accept": "*/*"}
        if request.body is not None:
            headers["Content-Type"] = "application/json"
        kind, _, value = validator.partition(" ")
        if value:
            headers["If-None-Match" if kind == "etag" else "If-Modified-Since"] = value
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
        if status == 304 and value:
            upstream.record(PROVIDER, _outcome(200))
            return Answer(None, validator)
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
        return Answer(body, _validator(resp_headers))


def _validator(headers: Mapping[str, str]) -> str:
    for kind, name in (("etag", "etag"), ("modified", "last-modified")):
        value = headers.get(name, "")
        if value and value.isprintable() and len(value) <= MAX_VALIDATOR:
            return f"{kind} {value}"
    return ""
