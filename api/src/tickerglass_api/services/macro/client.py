"""HTTP client of the economic calendar sources: https only, three hosts, redirects never
followed (`urllib_send`), bodies capped at 5 MB. The User-Agent names the app only."""

import logging
import urllib.parse

from ... import __version__
from ...metrics import upstream
from ...providers.base import ProviderError, RateLimited, UpstreamUnavailable
from ...providers.http import Send, _outcome, _retry_after, urllib_send

log = logging.getLogger(__name__)

ALLOWED_HOSTS = frozenset({"www.bea.gov", "www.census.gov", "www.federalreserve.gov"})
MAX_BODY_BYTES = 5 * 1024 * 1024
TIMEOUT_S = 20.0
PROVIDER = "macro"


class MacroClient:
    def __init__(self, *, send: Send = urllib_send, timeout_s: float = TIMEOUT_S) -> None:
        self._send = send
        self._timeout_s = timeout_s

    def get_bytes(self, url: str) -> bytes:
        """The body of a 2xx answer. `ProviderError` for a URL outside the allowlist, a bad
        status or an oversized body; `RateLimited` for 429 and 403 (a blocked address);
        `UpstreamUnavailable` when unreachable or 5xx."""
        parts = urllib.parse.urlsplit(url)
        if parts.scheme != "https" or (parts.hostname or "") not in ALLOWED_HOSTS or parts.port:
            raise ProviderError("economic calendar: host not allowed")
        where = f"{parts.hostname}{parts.path}"
        headers = {"User-Agent": f"TickerGlass/{__version__}", "Accept": "*/*"}
        try:
            status, resp_headers, body = self._send(url, headers, self._timeout_s)
        except ProviderError:
            upstream.record(PROVIDER, "error")
            raise
        except OSError as exc:
            upstream.record(PROVIDER, "unavailable")
            log.debug("request to %s failed: %s", where, type(exc).__name__)
            raise UpstreamUnavailable(f"{where}: {type(exc).__name__}") from None
        upstream.record(PROVIDER, _outcome(status))
        if status in (429, 403):
            raise RateLimited(f"{where}: HTTP {status}", _retry_after(resp_headers))
        if status >= 500:
            raise UpstreamUnavailable(f"{where}: HTTP {status}")
        if not 200 <= status < 300:
            raise ProviderError(f"{where}: HTTP {status}")
        if len(body) > MAX_BODY_BYTES:
            raise ProviderError(f"{where}: response too large")
        return body
