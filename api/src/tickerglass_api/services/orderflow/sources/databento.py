"""Databento live gateway: one TCP session per symbol, `mbp-10` records as JSON lines.

MBP-10 holds every trade as well as the ten best levels, so one schema gives both. A trade is a
record with action "T"; side B is a buying aggressor, A a selling one, N unknown (counted in
neither). The record shapes follow Databento's encoder and documentation; they have not been
seen from a live gateway, so anything unexpected is skipped."""

import asyncio
import contextlib
import hashlib
import json
import re
from typing import Any

from pydantic import BaseModel, ConfigDict, Field, SecretStr, field_validator

from ..types import BookSnapshot, FlowCapabilities, Side, Trade
from .common import ConnectorSource, Feed, SourceError

PORT = 13000
HEARTBEAT_S = 5
#: No line at all for this long: the connection is gone (heartbeats come every 5 s).
READ_TIMEOUT_S = 9.0
NO_PRICE = 2**63 - 1


class DatabentoConfig(BaseModel):
    model_config = ConfigDict(extra="forbid")

    api_key: SecretStr = Field(title="API key")
    dataset: str = Field("XNAS.ITCH", title="Dataset")

    @field_validator("api_key")
    @classmethod
    def _key(cls, value: SecretStr) -> SecretStr:
        if not re.fullmatch(r"[A-Za-z0-9_-]{16,64}", value.get_secret_value()):
            raise ValueError("That does not look like a Databento API key")
        return value

    @field_validator("dataset")
    @classmethod
    def _dataset(cls, value: str) -> str:
        # Part of the host name, so nothing but the two plain parts of a dataset code.
        if not re.fullmatch(r"[A-Z0-9]{3,8}\.[A-Z0-9]{3,12}", value.upper()):
            raise ValueError("A dataset looks like XNAS.ITCH")
        return value.upper()


def gateway_host(dataset: str) -> str:
    return f"{dataset.lower().replace('.', '-')}.lsg.databento.com"


def _fields(line: bytes) -> dict[str, str]:
    text = line.decode("ascii", "replace").strip()
    return dict(part.split("=", 1) for part in text.split("|") if "=" in part)


def _integer(value: Any) -> int | None:
    try:
        return int(value)
    except (TypeError, ValueError):
        return None


def _price(value: Any) -> float | None:
    raw = _integer(value)
    if raw is None or raw == NO_PRICE or raw <= 0:
        return None
    return raw / 1e9


class Databento(ConnectorSource):
    id = "databento"
    name = "Databento"
    description = (
        "Pay-as-you-go market data. Live order book data needs a plan and licence that include it."
    )
    terms = (
        "Databento licences live data per dataset and user. Databento lists live Nasdaq depth "
        "as commercial use only."
    )
    capabilities = FlowCapabilities(depth=True, trades=True)
    config_model = DatabentoConfig
    credential_fields = ("api_key",)
    config: DatabentoConfig

    def no_depth_reason(self) -> str:
        return (
            "No order book has arrived. Check that your Databento plan and licence include "
            f"live order book data for {self.config.dataset}."
        )

    async def _read(self, feed: Feed) -> None:
        unreachable = SourceError("Databento cannot be reached.", code="unreachable")
        try:
            reader, writer = await self.t.dial(gateway_host(self.config.dataset), PORT)
        except OSError:
            raise unreachable from None

        async def line() -> bytes:
            try:
                async with asyncio.timeout(READ_TIMEOUT_S):
                    data = await reader.readline()
            except TimeoutError:
                raise SourceError(
                    "Databento stopped answering. Reconnecting.", code="silent"
                ) from None
            except (OSError, ValueError):
                raise unreachable from None
            if not data:
                raise SourceError("Databento closed the connection. Reconnecting.", code="closed")
            return data

        async def send(text: str) -> None:
            writer.write(text.encode("ascii"))
            await writer.drain()

        try:
            await self._authenticate(line, send)
            await send(
                f"schema=mbp-10|stype_in=raw_symbol|symbols={feed.symbol.replace('-', '.')}"
                "|is_last=1\n"
            )
            await send("start_session=0\n")
            feed.ready()
            while True:
                self._record(feed, await line())
        except OSError:
            raise unreachable from None
        finally:
            with contextlib.suppress(Exception):
                writer.close()

    async def _authenticate(self, line: Any, send: Any) -> None:
        key = self.config.api_key.get_secret_value()
        challenge = None
        for _ in range(5):
            challenge = _fields(await line()).get("cram")
            if challenge:
                break
        if not challenge:
            raise SourceError("Databento did not answer the login.", code="bad_answer")
        digest = hashlib.sha256(f"{challenge}|{key}".encode()).hexdigest()
        await send(
            f"auth={digest}-{key[-5:]}|dataset={self.config.dataset}|encoding=json|ts_out=0"
            f"|heartbeat_interval_s={HEARTBEAT_S}|client=TickerGlass\n"
        )
        for _ in range(5):
            answer = _fields(await line())
            if "success" not in answer:
                continue
            if answer["success"] == "1":
                return
            raise _refusal(answer.get("error", ""), None) or SourceError(
                "Databento refused the login. Check the API key and the dataset.",
                fatal=True,
                code="auth",
            )
        raise SourceError("Databento did not answer the login.", code="bad_answer")

    def _record(self, feed: Feed, data: bytes) -> None:
        try:
            record = json.loads(data)
            header = record["hd"]
            rtype = header.get("rtype")
        except (ValueError, KeyError, TypeError, AttributeError):
            return  # not a record (metadata, or a broken line): no sign of life either
        if rtype == 21 or "err" in record:
            code = _integer(record.get("code"))
            if code in (7, 8):  # records skipped: every MBP-10 record holds the whole top
                feed.rx()
                return
            raise _refusal(str(record.get("err", "")), code) or SourceError(
                "Databento reported an error. Reconnecting.", code="upstream", cooldown_s=5.0
            )
        feed.rx()
        rows = record.get("levels")
        if rtype != 10 or not isinstance(rows, list):
            return
        if record.get("action") == "R":
            feed.book(BookSnapshot(bids=[], asks=[]))
            return
        self._trade(feed, record, header)
        bids: list[tuple[float, float]] = []
        asks: list[tuple[float, float]] = []
        for row in rows:
            if not isinstance(row, dict):
                continue
            for side, price, size in ((bids, "bid_px", "bid_sz"), (asks, "ask_px", "ask_sz")):
                p, s = _price(row.get(price)), _integer(row.get(size))
                if p is not None and s is not None and s > 0:
                    side.append((p, float(s)))
        feed.book(BookSnapshot(bids=bids, asks=asks))

    def _trade(self, feed: Feed, record: dict[str, Any], header: dict[str, Any]) -> None:
        if record.get("action") != "T" or record.get("side") not in ("A", "B"):
            return
        price = _price(record.get("price"))
        size = _integer(record.get("size"))
        ts = _integer(header.get("ts_event"))
        if price is None or not size or size < 0 or not ts:
            return
        side: Side = 1 if record["side"] == "B" else -1
        feed.trades([Trade(ts // 1_000_000, price, float(size), side)])


def _refusal(text: str, code: int | None) -> SourceError | None:
    """Our wording for a gateway error; None for one we do not know."""
    lower = text.lower()
    if code == 3 or "connection limit" in lower or "too many" in lower:
        # Not fatal: once a session ends, this one gets in.
        return SourceError(
            "Databento's connection limit for this dataset is reached. Trying again shortly.",
            code="limit",
            cooldown_s=60.0,
        )
    if any(word in lower for word in ("entitle", "licen", "not authorized", "permission")):
        return SourceError(
            "Databento says your plan or licence does not include this live data. It must "
            "include live order book data for the dataset.",
            fatal=True,
            code="entitlement",
        )
    if code in (1, 2):
        return SourceError("Databento rejected the API key.", fatal=True, code="auth")
    if code == 4:
        return SourceError(
            "Databento does not know this symbol in the dataset.", fatal=True, code="symbol"
        )
    if code == 5:
        return SourceError(
            "Databento rejected the subscription. Check that the dataset has live order book data.",
            fatal=True,
            code="entitlement",
        )
    return None
