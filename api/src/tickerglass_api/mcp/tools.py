"""The MCP tools (docs/design/mcp-server.md §4): read-only views of market data and of the
signed-in user's saved data.

Each tool is a pydantic input model (its JSON Schema is the tool's `inputSchema`, with
`additionalProperties: false`) and a plain function `run(env, args) -> dict`. They call the
same services and converters the HTTP routes use, never the routes themselves. `Env.session()`
is the only way to the database and it is owner-scoped (`ownership.py`): there is no system
session in this module. Results are capped (rows, bars, text) and carry a `truncated` flag.
Problems the model can act on raise `ToolError`; the server turns them into `isError` results.
"""

from __future__ import annotations

import json
import math
from collections.abc import Callable, Iterator
from contextlib import contextmanager
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field, ValidationError
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from .. import models as m
from ..accounts import CurrentUser
from ..intervals import INTERVALS, resolve_interval
from ..ownership import owner_session
from ..routes._symbol import clean_symbol
from ..routes.bars import MAX_TS, MIN_TS, load_bars
from ..routes.screener import fundamentals_available, insiders_available, scan_payload
from ..services.screener.fields import definitions
from ..services.screener.query import ScanError
from ..services.screener.schemas import ScanRequest
from ..userdata import alerts as al
from ..userdata import portfolio as pf
from ..userdata import store

#: Rows and sizes (every cap has a `truncated` flag in its result).
MAX_QUOTE_SYMBOLS = 50
MAX_BARS = 1000
MAX_NEWS = 30
MAX_INSIDER_TRADES = 200
MAX_SEC_FILINGS = 100
MAX_HOLDERS = 50
MAX_EVENTS_PER_KIND = 40
MAX_SCAN_ROWS = 50
MAX_FIELDS_LISTED = 400
MAX_WATCHLISTS = 50
MAX_ALERTS = 200
MAX_LOG_ENTRIES = 50
MAX_NOTES = 100
NOTE_TEXT_CHARS = 2000
MAX_PORTFOLIOS = 20
MAX_TRANSACTIONS = 1000
#: Characters of one tool result (the JSON text; the structured copy is the same data).
MAX_RESULT_CHARS = 500_000

INFO_ONLY = " Data is for information only, not financial advice."

Json = dict[str, Any]


class ToolError(Exception):
    """A problem to tell the model (bad arguments, no data, provider trouble)."""


@dataclass(frozen=True)
class Env:
    """What a tool run may use: the app (services on `app.state`) and the calling user."""

    app: Any
    user: CurrentUser

    @contextmanager
    def session(self) -> Iterator[Session]:
        """A database session limited to this user's rows (the same scoping as the routes')."""
        with owner_session(self.app.state.sessionmaker, self.user.id) as session:
            yield session


class Args(BaseModel):
    model_config = ConfigDict(extra="forbid")


@dataclass(frozen=True)
class Tool:
    name: str
    title: str
    description: str
    args: type[Args]
    run: Callable[[Env, Any], Json]
    #: Reaches an external data provider (as opposed to reading this app's own database).
    open_world: bool


def input_schema(model: type[BaseModel]) -> Json:
    """The model's JSON Schema without the `title` noise (the client's model reads it)."""

    def clean(node: Any, in_properties: bool = False) -> Any:
        if isinstance(node, dict):
            return {
                k: clean(v, k == "properties" and not in_properties)
                for k, v in node.items()
                if in_properties or k != "title"
            }
        if isinstance(node, list):
            return [clean(v) for v in node]
        return node

    schema: Json = clean(model.model_json_schema())
    schema["additionalProperties"] = False
    return schema


def validation_text(exc: ValidationError) -> str:
    """The first problems of a failed validation, one line each."""
    lines = []
    for err in exc.errors()[:5]:
        where = ".".join(str(p) for p in err["loc"]) or "arguments"
        lines.append(f"{where}: {err['msg']}")
    return "invalid arguments: " + "; ".join(lines)


def clean_json(value: Any) -> Any:
    """JSON-safe copy: models and datetimes become plain values, NaN / infinity become null."""
    if isinstance(value, BaseModel):
        return clean_json(value.model_dump(mode="json", by_alias=True))
    if isinstance(value, dict):
        return {str(k): clean_json(v) for k, v in value.items()}
    if isinstance(value, list | tuple):
        return [clean_json(v) for v in value]
    if isinstance(value, float):
        return value if math.isfinite(value) else None
    if isinstance(value, datetime):
        return (value if value.tzinfo else value.replace(tzinfo=UTC)).isoformat()
    return value


def _symbol(value: str) -> str:
    try:
        return clean_symbol(value).upper()
    except ValueError as exc:
        raise ToolError(f"invalid symbol {value!r}: {exc}") from None


def _iso(value: datetime | None) -> str | None:
    if value is None:
        return None
    return (value if value.tzinfo else value.replace(tzinfo=UTC)).isoformat()


# ------------------------------------------------------------------ market data


class SearchSymbolsArgs(Args):
    query: str = Field(
        min_length=1, max_length=64, description="Company name or ticker fragment, e.g. 'apple'."
    )
    limit: int = Field(default=10, ge=1, le=20)


def search_symbols(env: Env, a: SearchSymbolsArgs) -> Json:
    found = env.app.state.symbol_service.search(a.query, a.limit)
    return {"results": found, "count": len(found)}


class GetQuotesArgs(Args):
    symbols: list[str] = Field(
        min_length=1,
        max_length=MAX_QUOTE_SYMBOLS,
        description="Tickers, e.g. ['AAPL', 'MSFT', 'BTC-USD'].",
    )


def get_quotes(env: Env, a: GetQuotesArgs) -> Json:
    wanted = list(dict.fromkeys(_symbol(s) for s in a.symbols))
    state = env.app.state
    with state.upstream_guard.priority("visible"):
        rows = state.market_service.quotes(wanted)
    seen = {str(r.get("symbol", "")).upper() for r in rows}
    out: Json = {"quotes": rows, "missing": [s for s in wanted if s not in seen]}
    if credits := state.official.credits(wanted):
        out["sources"] = credits
    return out


def _timestamp(value: int | str | None, label: str) -> int | None:
    if value is None:
        return None
    if isinstance(value, int):
        seconds = value
    elif value.strip().lstrip("-").isdigit():
        seconds = int(value)
    else:
        try:
            parsed = datetime.fromisoformat(value.strip())
        except ValueError:
            raise ToolError(
                f"{label}: use an ISO 8601 date or datetime ('2026-01-15', "
                "'2026-01-15T14:30:00Z') or unix seconds"
            ) from None
        seconds = int((parsed if parsed.tzinfo else parsed.replace(tzinfo=UTC)).timestamp())
    if not MIN_TS <= seconds <= MAX_TS:
        raise ToolError(f"{label}: out of range")
    return seconds


class GetBarsArgs(Args):
    symbol: str = Field(description="Ticker, e.g. 'AAPL'.")
    interval: str = Field(
        default="1d", description="Bar size: " + ", ".join(INTERVALS) + " (1h = 60m)."
    )
    count: int = Field(
        default=100, ge=1, le=MAX_BARS, description="Most recent bars to return (max 1000)."
    )
    from_: int | str | None = Field(
        default=None,
        alias="from",
        description="Inclusive start: ISO 8601 date/time or unix seconds.",
    )
    to: int | str | None = Field(
        default=None,
        description="Exclusive end: ISO 8601 date/time or unix seconds. Pass the oldest `t` of a "
        "result to page backwards.",
    )
    adjusted: bool = Field(default=False, description="Dividend-adjusted prices.")
    prepost: bool = Field(default=False, description="Include pre- and post-market bars.")


def get_bars(env: Env, a: GetBarsArgs) -> Json:
    try:
        spec = resolve_interval(a.interval)
    except ValueError as exc:
        raise ToolError(str(exc)) from None
    state = env.app.state
    bars = load_bars(
        state.bar_service,
        state.upstream_guard,
        "visible",
        _symbol(a.symbol),
        spec,
        start=_timestamp(a.from_, "from"),
        end=_timestamp(a.to, "to"),
        limit=a.count,
        adjusted=a.adjusted,
        prepost=a.prepost,
    )
    out = bars.model_dump()
    out["count"] = len(bars.t)
    # More (older) bars exist than were returned: page with `to` = the oldest `t`.
    out["truncated"] = bars.hasMore
    if credits := state.official.credits([bars.symbol]):
        out["sources"] = credits
    return out


class SymbolArgs(Args):
    symbol: str = Field(description="Ticker, e.g. 'AAPL'.")


def get_fundamentals(env: Env, a: SymbolArgs) -> Json:
    symbol = _symbol(a.symbol)
    state = env.app.state
    with state.upstream_guard.priority("visible"):
        data = state.market_service.fundamentals(symbol)
    return {"symbol": symbol, "fundamentals": data}


def get_events(env: Env, a: SymbolArgs) -> Json:
    symbol = _symbol(a.symbol)
    state = env.app.state
    with state.upstream_guard.priority("visible"):
        data = state.market_service.events(symbol)
    events: Json = {}
    truncated = False
    for kind, items in data.items():
        if isinstance(items, list) and len(items) > MAX_EVENTS_PER_KIND:
            # Keep the newest (they carry a unix-second `t`; oldest first in the provider's order).
            items = sorted(items, key=lambda e: e.get("t", 0) if isinstance(e, dict) else 0)
            items = items[-MAX_EVENTS_PER_KIND:]
            truncated = True
        events[kind] = items
    return {"symbol": symbol, "events": events, "truncated": truncated}


class InsiderTradesArgs(Args):
    symbol: str = Field(description="US ticker, e.g. 'AAPL'.")
    days: int = Field(default=365, ge=1, le=730, description="Look back this many days.")


def get_insider_trades(env: Env, a: InsiderTradesArgs) -> Json:
    symbol = _symbol(a.symbol)
    out: Json = env.app.state.insiders.get(symbol, a.days)
    trades = out["trades"]
    if len(trades) > MAX_INSIDER_TRADES:
        out["trades"] = trades[:MAX_INSIDER_TRADES]
        out["truncated"] = True
    else:
        out["truncated"] = False
    return out


class SecFilingsArgs(Args):
    symbol: str = Field(description="US ticker, e.g. 'AAPL'.")
    group: Literal["periodic", "current", "ownership", "proxy", "offering", "other"] | None = Field(
        default=None,
        description="Only this group: periodic (10-K, 10-Q), current (8-K), ownership "
        "(13D/G), proxy, offering or other.",
    )
    limit: int = Field(default=20, ge=1, le=MAX_SEC_FILINGS)


def get_sec_filings(env: Env, a: SecFilingsArgs) -> Json:
    symbol = _symbol(a.symbol)
    out: Json = env.app.state.filings.get(symbol, a.limit, a.group)
    return out


class InstitutionalHoldersArgs(Args):
    symbol: str = Field(description="US ticker, e.g. 'AAPL'.")
    limit: int = Field(default=15, ge=1, le=MAX_HOLDERS)


def get_institutional_holders(env: Env, a: InstitutionalHoldersArgs) -> Json:
    symbol = _symbol(a.symbol)
    out: Json = env.app.state.holders.get(symbol, a.limit)
    return out


class GetNewsArgs(Args):
    symbol: str = Field(description="Ticker, e.g. 'AAPL'.")
    limit: int = Field(default=10, ge=1, le=MAX_NEWS)


def get_news(env: Env, a: GetNewsArgs) -> Json:
    symbol = _symbol(a.symbol)
    state = env.app.state
    with state.upstream_guard.priority("visible"):
        items = state.market_service.news(symbol, a.limit)
    return {"symbol": symbol, "items": items, "count": len(items)}


# --------------------------------------------------------------------- screener


class ScreenerFieldsArgs(Args):
    category: str | None = Field(
        default=None,
        max_length=32,
        description=(
            "Only this category: price, performance, technical, volume, fundamental, insider, meta."
        ),
    )


def screener_fields(env: Env, a: ScreenerFieldsArgs) -> Json:
    """One line per available field, grouped by category: `id (type, unit) ops ...; values ...`."""
    fields = definitions(
        fundamentals=fundamentals_available(env.app), insiders=insiders_available(env.app)
    )
    wanted = (a.category or "").strip().lower()
    categories: dict[str, list[str]] = {}
    count = 0
    truncated = False
    for f in fields:
        if not f.available or (wanted and f.category != wanted):
            continue
        if count >= MAX_FIELDS_LISTED:
            truncated = True
            break
        count += 1
        unit = f", {f.unit}" if f.unit else ""
        ops = f" ops {' '.join(f.ops)}" if f.ops else ""
        values = f"; values {'|'.join(f.enum_values)}" if f.enum_values else ""
        categories.setdefault(f.category, []).append(f"{f.id} ({f.type}{unit}){ops}{values}")
    out: Json = {"categories": categories, "count": count, "truncated": truncated}
    if wanted and not categories:
        known = sorted({f.category for f in fields})
        out["note"] = f'no fields in "{wanted}"; categories: {", ".join(known)}'
    return out


class ScreenerScanArgs(Args):
    universe: dict[str, Any] = Field(
        description="What to scan: {kind:'class', cls:'stocks'|'etfs'|'crypto'|'commodities'}, "
        "{kind:'list', id}, {kind:'watchlist', id} (one of the user's watchlist ids) or "
        "{kind:'symbols', symbols:[...]}."
    )
    filter: dict[str, Any] | None = Field(
        default=None,
        description="{op:'and'|'or', rules:[...]}; a rule is {field, op, value}, "
        "{formula, op, value} (arithmetic over numeric fields) or a nested group (depth 2). "
        "Field ids, operators and value types come from screener_fields. "
        "Omit to list the universe.",
    )
    sort: dict[str, Any] | None = Field(
        default=None, description="{field, dir:'asc'|'desc'}. Default: dollar volume, descending."
    )
    limit: int = Field(default=25, ge=1, le=MAX_SCAN_ROWS)
    offset: int = Field(default=0, ge=0, le=100_000)
    fields: list[str] | None = Field(
        default=None, max_length=60, description="Field ids to return per row (default: all)."
    )


def screener_scan(env: Env, a: ScreenerScanArgs) -> Json:
    body = {k: v for k, v in a.model_dump().items() if v is not None}
    try:
        request = ScanRequest.model_validate(body)
    except ValidationError as exc:
        raise ToolError(validation_text(exc)) from None
    try:
        with env.session() as session:
            _, payload = scan_payload(env.app, session, env.app.state.settings, request)
    except ScanError as exc:
        where = f" (at {exc.path})" if exc.path else ""
        raise ToolError(f"{exc.code}: {exc.message}{where}") from None
    assert payload is not None  # no If-None-Match was given
    out: Json = json.loads(payload)
    out["truncated"] = out["total"] > out["offset"] + len(out["rows"])
    return out


# -------------------------------------------------------------------- user data


class NoArgs(Args):
    pass


def list_watchlists(env: Env, _: NoArgs) -> Json:
    q = (
        select(m.Watchlist)
        .order_by(m.Watchlist.created_at, m.Watchlist.id)
        .limit(MAX_WATCHLISTS + 1)
    )
    with env.session() as session:
        rows = list(session.scalars(q))
        lists = [store.watchlist(r) for r in rows[:MAX_WATCHLISTS]]
    return {
        "watchlists": [
            {"id": w.id, "name": w.name, "items": w.items, "updatedAt": w.updated_at} for w in lists
        ],
        "truncated": len(rows) > MAX_WATCHLISTS,
    }


class ListAlertsArgs(Args):
    status: Literal["active", "paused", "triggered", "expired", "error"] | None = Field(
        default=None, description="Only alerts in this status."
    )
    symbol: str | None = Field(default=None, max_length=128, description="Only this symbol.")
    log_limit: int = Field(
        default=10,
        ge=0,
        le=MAX_LOG_ENTRIES,
        alias="logLimit",
        description="Most recent times an alert fired to include (0 = none).",
    )


def list_alerts(env: Env, a: ListAlertsArgs) -> Json:
    q = select(m.Alert).order_by(m.Alert.created_at.desc(), m.Alert.id).limit(MAX_ALERTS + 1)
    if a.status is not None:
        q = q.where(m.Alert.status == a.status)
    if a.symbol is not None:
        q = q.where(m.Alert.symbol == a.symbol)
    now = datetime.now(UTC)
    with env.session() as session:
        rows = list(session.scalars(q))
        alerts: list[Json] = []
        for r in rows[:MAX_ALERTS]:
            alert = al.alert_out(r)
            # An active alert past its expiry is expired (the app flips the stored status lazily).
            expired = (
                r.status == "active" and alert.expires_at is not None and alert.expires_at <= now
            )
            alerts.append(
                {
                    "id": alert.id,
                    "name": alert.name,
                    "symbol": alert.symbol,
                    "interval": alert.interval,
                    "status": "expired" if expired else alert.status,
                    "statusReason": alert.status_reason,
                    "message": alert.message,
                    "condition": alert.spec,
                    "expiresAt": _iso(alert.expires_at),
                    "fireCount": alert.fire_count,
                    "lastFiredAt": _iso(alert.last_fired_at),
                    "createdAt": _iso(alert.created_at),
                }
            )
        recent: list[Json] = []
        if a.log_limit:
            lq = select(m.AlertLog).order_by(m.AlertLog.id.desc()).limit(a.log_limit)
            if a.symbol is not None:
                lq = lq.where(m.AlertLog.symbol == a.symbol)
            for log_row in session.scalars(lq):
                entry = al.log_entry(log_row, [])
                recent.append(
                    {
                        "id": entry.id,
                        "alertId": entry.alert_id,
                        "alertName": entry.alert_name,
                        "symbol": entry.symbol,
                        "interval": entry.interval,
                        "firedAt": _iso(entry.fired_at),
                        "barTime": entry.bar_time,
                        "message": entry.message,
                        "values": entry.values,
                    }
                )
    return {"alerts": alerts, "recentFires": recent, "truncated": len(rows) > MAX_ALERTS}


class ListNotesArgs(Args):
    kind: Literal["note", "journal", "all"] = Field(
        default="note", description="'note' (the notes panel), 'journal' (trade journal) or 'all'."
    )
    symbol: str | None = Field(default=None, description="Only notes about this ticker.")
    limit: int = Field(default=50, ge=1, le=MAX_NOTES, description="Newest notes to return.")


def list_notes(env: Env, a: ListNotesArgs) -> Json:
    q = select(m.Note).order_by(m.Note.created_at.desc(), m.Note.id).limit(a.limit + 1)
    if a.kind != "all":
        q = q.where(m.Note.kind == a.kind)
    if a.symbol is not None:
        q = q.where(m.Note.symbol == _symbol(a.symbol))
    with env.session() as session:
        rows = list(session.scalars(q))
        notes = [store.note(r) for r in rows[: a.limit]]
    out: list[Json] = []
    for n in notes:
        cut = len(n.text) > NOTE_TEXT_CHARS
        out.append(
            {
                "id": n.id,
                "symbol": n.symbol,
                "kind": n.kind,
                "text": n.text[:NOTE_TEXT_CHARS],
                "textTruncated": cut,
                "createdAt": _iso(n.created_at),
                "updatedAt": _iso(n.updated_at),
            }
        )
    return {"notes": out, "truncated": len(rows) > a.limit}


class ListPortfoliosArgs(Args):
    tx_limit: int = Field(
        default=100,
        ge=0,
        le=500,
        alias="txLimit",
        description="Newest transactions to include per portfolio (0 = none).",
    )


def list_portfolios(env: Env, a: ListPortfoliosArgs) -> Json:
    q = (
        select(m.Portfolio)
        .order_by(m.Portfolio.created_at, m.Portfolio.id)
        .limit(MAX_PORTFOLIOS + 1)
    )
    budget = MAX_TRANSACTIONS
    truncated = False
    out: list[Json] = []
    with env.session() as session:
        rows = list(session.scalars(q))
        truncated = len(rows) > MAX_PORTFOLIOS
        for row in rows[:MAX_PORTFOLIOS]:
            p = pf.portfolio_out(row)
            where = m.PortfolioTransaction.portfolio_id == row.id
            total = (
                session.scalar(
                    select(func.count()).select_from(m.PortfolioTransaction).where(where)
                )
                or 0
            )
            take = min(a.tx_limit, budget)
            txs: list[Json] = []
            if take:
                tq = (
                    select(m.PortfolioTransaction)
                    .where(where)
                    .order_by(
                        m.PortfolioTransaction.time.desc(),
                        m.PortfolioTransaction.seq.desc(),
                        m.PortfolioTransaction.id,
                    )
                    .limit(take)
                )
                for tx in reversed([pf.tx_out(r) for r in session.scalars(tq)]):
                    txs.append(
                        {
                            "id": tx.id,
                            "kind": tx.kind,
                            "time": _iso(tx.time),
                            "symbol": tx.symbol,
                            "quantity": tx.quantity,
                            "price": tx.price,
                            "amount": tx.amount,
                            "fee": tx.fee,
                            "currency": tx.currency,
                            "note": tx.note,
                        }
                    )
            budget -= len(txs)
            cut = len(txs) < total
            truncated = truncated or cut
            out.append(
                {
                    "id": p.id,
                    "name": p.name,
                    "baseCurrency": p.base_currency,
                    "benchmark": p.benchmark,
                    "costMethod": p.cost_method,
                    "targets": p.targets.model_dump(by_alias=True) if p.targets else None,
                    "transactionCount": total,
                    "transactions": txs,
                    "transactionsTruncated": cut,
                }
            )
    return {"portfolios": out, "truncated": truncated}


# ------------------------------------------------------------------ the registry

TOOLS: tuple[Tool, ...] = (
    Tool(
        "search_symbols",
        "Search symbols",
        "Find tickers by company name or symbol fragment. Returns symbol, name and exchange "
        "matches from the data provider.",
        SearchSymbolsArgs,
        search_symbols,
        True,
    ),
    Tool(
        "get_quotes",
        "Get quotes",
        "Latest quotes (price, change, volume, market state) for up to 50 tickers. Unknown "
        "tickers are listed under `missing`. Economic series (STATS:) come with `sources`: name "
        "them when you quote a value." + INFO_ONLY,
        GetQuotesArgs,
        get_quotes,
        True,
    ),
    Tool(
        "get_bars",
        "Get price bars",
        "OHLCV candles for one ticker, columnar: parallel arrays t (unix seconds, bar open), "
        "o, h, l, c, v. Returns the most recent `count` bars (max 1000) before `to`; "
        "`truncated` means older bars exist. Economic series (STATS:, one value per month or "
        "quarter) come with `sources`: name them when you quote a value." + INFO_ONLY,
        GetBarsArgs,
        get_bars,
        True,
    ),
    Tool(
        "get_fundamentals",
        "Get fundamentals",
        "Valuation and financial ratios for one ticker, when the data provider has them; "
        "otherwise an error says so." + INFO_ONLY,
        SymbolArgs,
        get_fundamentals,
        True,
    ),
    Tool(
        "get_events",
        "Get corporate events",
        "Earnings, dividends and splits for one ticker (the 40 most recent of each), when the "
        "data provider has them.",
        SymbolArgs,
        get_events,
        True,
    ),
    Tool(
        "get_insider_trades",
        "Get insider trades",
        "Insider transactions (SEC Form 4) of a US-listed ticker, newest first, with a 90-day "
        "summary of open-market buys and sells. `status` says when the symbol is not a US "
        "ticker or the server has no SEC contact configured.",
        InsiderTradesArgs,
        get_insider_trades,
        True,
    ),
    Tool(
        "get_sec_filings",
        "Get SEC filings",
        "Recent SEC filings (10-K, 10-Q, 8-K with its item numbers, ...) of a US-listed ticker, "
        "newest first, with links. `status` says when the symbol is not a US ticker or the "
        "server has no SEC contact configured.",
        SecFilingsArgs,
        get_sec_filings,
        True,
    ),
    Tool(
        "get_institutional_holders",
        "Get institutional holders",
        "Largest institutional holders (SEC Form 13F, quarterly) of a US-listed ticker with the "
        "change since the previous quarter, new and closed positions. `status` says when the "
        "symbol is not a US ticker, the 13F data is not enabled or loaded on this server, or no "
        "CUSIP was found.",
        InstitutionalHoldersArgs,
        get_institutional_holders,
        True,
    ),
    Tool(
        "get_news",
        "Get news",
        "Recent news headlines for one ticker, when the data provider has news.",
        GetNewsArgs,
        get_news,
        True,
    ),
    Tool(
        "screener_fields",
        "List screener fields",
        "The fields the stock screener can filter and sort on, one line per field: "
        "`id (type, unit) ops ...; values ...`, grouped by category. Call this before "
        "screener_scan to learn valid field ids and operators.",
        ScreenerFieldsArgs,
        screener_fields,
        False,
    ),
    Tool(
        "screener_scan",
        "Run a screener scan",
        "Scan a universe (a class of assets, a list, one of the user's watchlists or explicit "
        "symbols) with filter rules and a sort, on the stored end-of-day snapshots. Returns "
        "`total` matches and up to 50 rows with the requested field values. Invalid requests "
        "return an error naming the offending part." + INFO_ONLY,
        ScreenerScanArgs,
        screener_scan,
        False,
    ),
    Tool(
        "list_watchlists",
        "List watchlists",
        "The user's watchlists with their symbols and section headers.",
        NoArgs,
        list_watchlists,
        False,
    ),
    Tool(
        "list_alerts",
        "List alerts",
        "The user's price/indicator alerts (name, symbol, interval, status, condition) and "
        "the most recent times alerts fired. Read-only: alerts cannot be created or changed "
        "here.",
        ListAlertsArgs,
        list_alerts,
        False,
    ),
    Tool(
        "list_notes",
        "List notes",
        "The user's notes or trade-journal notes, newest first, optionally for one ticker.",
        ListNotesArgs,
        list_notes,
        False,
    ),
    Tool(
        "list_portfolios",
        "List portfolios",
        "The user's portfolios with their recorded transactions (buys, sells, dividends, cash "
        "moves), newest transactions last. Holdings and profit are not computed here.",
        ListPortfoliosArgs,
        list_portfolios,
        False,
    ),
)

BY_NAME: dict[str, Tool] = {t.name: t for t in TOOLS}
