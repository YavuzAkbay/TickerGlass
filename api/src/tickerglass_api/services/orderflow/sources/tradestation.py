"""TradeStation: the v3 market depth stream (aggregated by price), after a browser login.

Depth only. Every message is taken as the whole book. The stream is newline-delimited JSON over
a chunked HTTP answer."""

import asyncio
import json
import urllib.parse
from typing import Any

from pydantic import BaseModel, ConfigDict, Field, SecretStr, field_validator

from ..types import BookSnapshot, FlowCapabilities
from .common import Feed, SourceError, levels
from .oauth import OAuthSource

AUTHORIZE_URL = "https://signin.tradestation.com/authorize"
TOKEN_URL = "https://signin.tradestation.com/oauth/token"
STREAM_URL = "https://api.tradestation.com/v3/marketdata/stream/marketdepth/aggregates/"
SCOPE = "openid offline_access MarketData Matrix"
#: The callback addresses TradeStation allows on a new API key.
CALLBACKS = tuple(
    ["http://localhost", *(f"http://localhost:{p}" for p in (80, 3000, 3001, 8080, 31022))]
)
#: Nothing at all for this long: the stream is gone (heartbeats come after 5 s of quiet).
READ_TIMEOUT_S = 9.0
MAX_LINE = 1024 * 1024
#: Rotating refresh tokens end this long after the login.
ROTATING_S = 86400.0


class TradeStationConfig(BaseModel):
    model_config = ConfigDict(extra="forbid")

    api_key: SecretStr = Field(title="API key")
    api_secret: SecretStr = Field(title="API secret")
    callback: str = Field("http://localhost:3000", title="Callback address")

    @field_validator("callback")
    @classmethod
    def _callback(cls, value: str) -> str:
        if value not in CALLBACKS:
            raise ValueError(f"The callback address must be one of: {', '.join(CALLBACKS)}")
        return value


class TradeStation(OAuthSource):
    id = "tradestation"
    name = "TradeStation"
    description = "Depth from your TradeStation account."
    terms = "TradeStation market data is for your own use under your account agreement."
    capabilities = FlowCapabilities(depth=True, trades=False)
    config_model = TradeStationConfig
    credential_fields = ("api_key", "api_secret", "callback")
    token_url = TOKEN_URL
    authorize_base = AUTHORIZE_URL
    config: TradeStationConfig

    def keys(self) -> tuple[str, str]:
        return (
            self.config.api_key.get_secret_value(),
            self.config.api_secret.get_secret_value(),
        )

    def callback(self) -> str:
        return self.config.callback

    def authorize_params(self) -> dict[str, str]:
        return {"audience": "https://api.tradestation.com", "scope": SCOPE}

    def token_request(self, grant: dict[str, str]) -> tuple[dict[str, str], dict[str, str]]:
        client, secret = self.keys()
        return {}, {**grant, "client_id": client, "client_secret": secret}

    def login_ends(self, previous: dict[str, Any] | None, answer: dict[str, Any]) -> float | None:
        if previous is None:
            return None
        ends = previous.get("login_ends")
        if ends is None and answer.get("refresh_token") not in (None, previous.get("refresh")):
            # A rotating key: the login itself ends a day after it began.
            return float(previous.get("logged_in", self.t.now())) + ROTATING_S
        return ends

    def _keep(self, previous: dict[str, Any] | None, answer: dict[str, Any]) -> dict[str, Any]:
        tokens = super()._keep(previous, answer)
        tokens["logged_in"] = (previous or {}).get("logged_in", self.t.now())
        return tokens

    async def _read(self, feed: Feed) -> None:
        token = await self.access_token()
        url = f"{STREAM_URL}{urllib.parse.quote(feed.symbol.replace('-', '.'))}?maxlevels=20"
        unreachable = SourceError("TradeStation cannot be reached.", code="unreachable")
        for attempt in (1, 2):
            try:
                stream = await self.t.open_stream(
                    url,
                    {
                        "Authorization": f"Bearer {token}",
                        "Accept": "application/vnd.tradestation.streams.v2+json",
                    },
                )
            except (OSError, ValueError, TimeoutError):
                raise unreachable from None
            if stream.status == 200:
                break
            await stream.close()
            if stream.status == 401 and attempt == 1:
                token = await self.access_token(stale=token)
                continue
            raise _status_error(stream.status)
        try:
            feed.ready()
            buffer = b""
            chunks = stream.chunks().__aiter__()
            while True:
                try:
                    async with asyncio.timeout(READ_TIMEOUT_S):
                        chunk = await anext(chunks)
                except StopAsyncIteration:
                    raise SourceError(
                        "TradeStation ended the stream. Reconnecting.", code="closed"
                    ) from None
                except TimeoutError:
                    raise SourceError(
                        "TradeStation stopped answering. Reconnecting.", code="silent"
                    ) from None
                except (OSError, ValueError, asyncio.IncompleteReadError):
                    raise unreachable from None
                *lines, buffer = (buffer + chunk).split(b"\n")
                if len(buffer) > MAX_LINE:
                    raise SourceError("TradeStation sent data that could not be read.")
                for line in lines:
                    self._message(feed, line.strip())
        finally:
            await stream.close()

    def _message(self, feed: Feed, line: bytes) -> None:
        if not line:
            return
        try:
            message = json.loads(line)
        except ValueError:
            # A change may have been in it: start over.
            raise SourceError(
                "TradeStation sent data that could not be read. Reconnecting.", code="bad_frame"
            ) from None
        if not isinstance(message, dict):
            return
        if "Error" in message:
            raise _stream_error(str(message["Error"]))
        if message.get("StreamStatus") == "GoAway":
            raise _stream_error("GoAway")
        feed.rx()
        if "Bids" in message or "Asks" in message:
            feed.book(
                BookSnapshot(
                    bids=levels(message.get("Bids"), "Price", "TotalSize"),
                    asks=levels(message.get("Asks"), "Price", "TotalSize"),
                )
            )


_NO_DEPTH = "TradeStation refused the depth data. Check that your account and API key include it."


def _status_error(status: int) -> SourceError:
    if status == 401:
        return SourceError(
            "TradeStation rejected the login. Log in again in Settings.", fatal=True, code="auth"
        )
    if status == 403:
        return SourceError(_NO_DEPTH, fatal=True, code="entitlement")
    if status == 429:
        return SourceError(
            "TradeStation's limit for streams is reached. Trying again in a minute.",
            code="limit",
            cooldown_s=60.0,
        )
    if status == 400:
        return SourceError("TradeStation does not accept this symbol.", fatal=True, code="symbol")
    return SourceError("TradeStation cannot be reached.", code="unreachable")


def _stream_error(kind: str) -> SourceError:
    if kind == "DualLogon":
        return SourceError(
            "TradeStation stopped the stream because of another login to your account. Press "
            "Test to start again.",
            fatal=True,
            code="dual_logon",
        )
    if kind == "BadRequest":
        return SourceError("TradeStation does not accept this symbol.", fatal=True, code="symbol")
    if kind in ("Forbidden", "Unauthorized"):
        return SourceError(_NO_DEPTH, fatal=True, code="entitlement")
    return SourceError("TradeStation interrupted the stream. Reconnecting.", code="upstream")
