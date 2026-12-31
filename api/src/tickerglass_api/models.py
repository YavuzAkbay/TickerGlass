from datetime import date, datetime
from typing import Any

from sqlalchemy import (
    JSON,
    BigInteger,
    Boolean,
    CheckConstraint,
    Date,
    DateTime,
    Float,
    ForeignKey,
    Index,
    Integer,
    LargeBinary,
    SmallInteger,
    String,
    Text,
    UniqueConstraint,
)
from sqlalchemy import (
    false as sa_false,
)
from sqlalchemy.orm import Mapped, mapped_column

from .db import Base

#: Length of `users.id` (uuid4 hex) and of every `owner_id`.
OWNER_ID_LEN = 32


def _owner(*, primary_key: bool = False, nullable: bool = False) -> Any:
    """The `owner_id` column of a top-level user-data table (docs/design/multi-user.md): a
    foreign key to `users` that cascades on delete. Part of the primary key where the table's
    natural key is per user (`settings`, `symbol_flags`); indexed otherwise."""
    return mapped_column(
        String(OWNER_ID_LEN),
        ForeignKey("users.id", ondelete="CASCADE"),
        primary_key=primary_key,
        nullable=nullable,
        index=not primary_key,
    )


class Bar(Base):
    """Cached OHLCV bar. `ts` is the bar open time in unix seconds (UTC).

    `close` is split-adjusted (as Yahoo returns it); `adj_close` is additionally
    dividend-adjusted. Adjusted OHLC is derived at read time via adj_close / close.
    """

    __tablename__ = "bars"
    # SQLite stores the table clustered on its primary key (migration 9b4e1c7a5d23).
    __table_args__ = {"sqlite_with_rowid": False}

    symbol: Mapped[str] = mapped_column(String(32), primary_key=True)
    interval: Mapped[str] = mapped_column(String(8), primary_key=True)
    prepost: Mapped[bool] = mapped_column(Boolean, primary_key=True)
    ts: Mapped[int] = mapped_column(BigInteger, primary_key=True)
    open: Mapped[float] = mapped_column(Float)
    high: Mapped[float] = mapped_column(Float)
    low: Mapped[float] = mapped_column(Float)
    close: Mapped[float] = mapped_column(Float)
    adj_close: Mapped[float] = mapped_column(Float)
    volume: Mapped[float] = mapped_column(Float)


class SeriesMeta(Base):
    """Fetch bookkeeping for one cached series."""

    __tablename__ = "series_meta"

    symbol: Mapped[str] = mapped_column(String(32), primary_key=True)
    interval: Mapped[str] = mapped_column(String(8), primary_key=True)
    prepost: Mapped[bool] = mapped_column(Boolean, primary_key=True)
    backfilled_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    tail_fetched_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    #: Earliest next tail refresh (market-session aware); null = derive from `tail_fetched_at`.
    next_check_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    #: Consecutive tail refreshes in open hours that brought no overdue newer bar.
    quiet_streak: Mapped[int] = mapped_column(Integer, default=0, server_default="0")
    #: Last time the series was read (updated at most hourly); used to prune unused series.
    last_accessed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class SymbolMeta(Base):
    """Cached symbol metadata (exchange, timezone, session, tick size, ...)."""

    __tablename__ = "symbol_meta"

    symbol: Mapped[str] = mapped_column(String(32), primary_key=True)
    data: Mapped[dict[str, Any]] = mapped_column(JSON)
    fetched_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))


class LocalSymbol(Base):
    """An imported symbol, `LOCAL:<NAME>` (docs/design/local-bars.md). Instance-wide market
    data like the cache, but never wiped, pruned or left out of backups."""

    __tablename__ = "local_symbols"

    symbol: Mapped[str] = mapped_column(String(32), primary_key=True)
    name: Mapped[str] = mapped_column(String(200))
    #: equity | index | crypto | forex | future | etf
    type: Mapped[str] = mapped_column(String(16))
    currency: Mapped[str] = mapped_column(String(10))
    #: IANA time zone: daily and longer bars are stamped at its local midnight.
    timezone: Mapped[str] = mapped_column(String(64))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))


class LocalBar(Base):
    """Imported OHLCV bar; `ts` follows the convention of `Bar.ts`."""

    __tablename__ = "local_bars"
    # Clustered on the primary key, like `bars`.
    __table_args__ = {"sqlite_with_rowid": False}

    symbol: Mapped[str] = mapped_column(
        String(32), ForeignKey("local_symbols.symbol", ondelete="CASCADE"), primary_key=True
    )
    interval: Mapped[str] = mapped_column(String(8), primary_key=True)
    ts: Mapped[int] = mapped_column(BigInteger, primary_key=True)
    open: Mapped[float] = mapped_column(Float)
    high: Mapped[float] = mapped_column(Float)
    low: Mapped[float] = mapped_column(Float)
    close: Mapped[float] = mapped_column(Float)
    adj_close: Mapped[float] = mapped_column(Float)
    volume: Mapped[float] = mapped_column(Float)


class ArchiveBar(Base):
    """A bar kept permanently (docs/design/history-archive.md), per cache source
    (`services/cache_source.py`). Mirrors what is written to `bars`; instance-wide market data
    that the cache wipes and pruning leave alone and backups include."""

    __tablename__ = "archive_bars"
    # Clustered on the primary key, like `bars`.
    __table_args__ = {"sqlite_with_rowid": False}

    source: Mapped[str] = mapped_column(String(64), primary_key=True)
    symbol: Mapped[str] = mapped_column(String(32), primary_key=True)
    interval: Mapped[str] = mapped_column(String(8), primary_key=True)
    prepost: Mapped[bool] = mapped_column(Boolean, primary_key=True)
    ts: Mapped[int] = mapped_column(BigInteger, primary_key=True)
    open: Mapped[float] = mapped_column(Float)
    high: Mapped[float] = mapped_column(Float)
    low: Mapped[float] = mapped_column(Float)
    close: Mapped[float] = mapped_column(Float)
    adj_close: Mapped[float] = mapped_column(Float)
    volume: Mapped[float] = mapped_column(Float)


class FlowMinute(Base):
    """One minute of one exchange's trades (docs/design/order-flow.md): buy and sell volume, and
    both by price. Instance-wide; left out of backups."""

    __tablename__ = "flow_minutes"
    __table_args__ = (
        Index("ix_flow_minutes_minute", "minute"),
        {"sqlite_with_rowid": False},
    )

    #: "crypto", or a stock source id.
    source: Mapped[str] = mapped_column(String(16), primary_key=True)
    #: The venue's pair (`BTC-USDT`), or the ticker.
    symbol: Mapped[str] = mapped_column(String(32), primary_key=True)
    venue: Mapped[str] = mapped_column(String(16), primary_key=True)
    #: Unix seconds of the minute's start.
    minute: Mapped[int] = mapped_column(BigInteger, primary_key=True)
    buy: Mapped[float] = mapped_column(Float)
    sell: Mapped[float] = mapped_column(Float)
    trades: Mapped[int] = mapped_column(Integer)
    #: Price step of `levels`.
    step: Mapped[float] = mapped_column(Float)
    #: zlib of (group index, buy, sell) records.
    levels: Mapped[bytes] = mapped_column(LargeBinary)
    #: USD value of the venue's quote at the time.
    rate: Mapped[float | None] = mapped_column(Float)
    #: The feed ran for the whole minute.
    complete: Mapped[bool] = mapped_column(Boolean)
    #: Bytes this row counts against the storage limit.
    size: Mapped[int] = mapped_column(Integer)


class AppMeta(Base):
    """Internal bookkeeping (e.g. which provider filled the market data cache). Not user
    data: it is never exported."""

    __tablename__ = "app_meta"

    key: Mapped[str] = mapped_column(String(64), primary_key=True)
    value: Mapped[Any] = mapped_column(JSON)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))


# -------------------------------------------------------------------- users
#
# Multi-user (docs/design/multi-user.md). Every top-level user-data table below carries an
# `owner_id`; `ownership.py` scopes every ORM query to the session's owner.


class User(Base):
    """An account. `role` is 'admin' or 'user'; `password_hash` is set for local (password)
    accounts only (`scrypt$n$r$p$salt$hash`, see `passwords.py`)."""

    __tablename__ = "users"

    id: Mapped[str] = mapped_column(String(OWNER_ID_LEN), primary_key=True)
    name: Mapped[str] = mapped_column(String(200))
    email: Mapped[str | None] = mapped_column(String(254))
    #: admin | user
    role: Mapped[str] = mapped_column(String(8), default="user", server_default="user")
    disabled: Mapped[bool] = mapped_column(Boolean, default=False, server_default=sa_false())
    password_hash: Mapped[str | None] = mapped_column(String(255))
    password_changed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    last_seen_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class UserIdentity(Base):
    """How a user signs in: `oidc:<sha256(issuer)[:12]>:<sub>`, `header:<name>` or
    `password:<username>` (lowercased)."""

    __tablename__ = "user_identities"

    key: Mapped[str] = mapped_column(String(300), primary_key=True)
    user_id: Mapped[str] = mapped_column(
        String(OWNER_ID_LEN), ForeignKey("users.id", ondelete="CASCADE"), index=True
    )
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))


# ---------------------------------------------------------------- user data
#
# Phase 7 persistence (docs/persistence.md). JSON payloads are opaque to the
# server but carry `schema_version` so clients can upgrade old shapes on read.
# `revision` starts at 1 and is bumped on every content write (optimistic
# concurrency: writers send the revision they based their change on).


class Layout(Base):
    """A named chart layout: chart state + indicator instances + per-chart settings."""

    __tablename__ = "layouts"

    owner_id: Mapped[str] = _owner()
    id: Mapped[str] = mapped_column(String(36), primary_key=True)
    name: Mapped[str] = mapped_column(String(200))
    state: Mapped[dict[str, Any]] = mapped_column(JSON)
    schema_version: Mapped[int] = mapped_column(Integer)
    revision: Mapped[int] = mapped_column(Integer)
    is_last_used: Mapped[bool] = mapped_column(Boolean, default=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))


class DrawingRow(Base):
    """One drawing (engine `Drawing` JSON). `symbol` null = synced across symbols."""

    __tablename__ = "drawings"

    owner_id: Mapped[str] = _owner()
    id: Mapped[str] = mapped_column(String(64), primary_key=True)
    symbol: Mapped[str | None] = mapped_column(String(32), index=True)
    pane_id: Mapped[str] = mapped_column(String(64))
    z: Mapped[int] = mapped_column(Integer)
    data: Mapped[dict[str, Any]] = mapped_column(JSON)
    schema_version: Mapped[int] = mapped_column(Integer)
    revision: Mapped[int] = mapped_column(Integer)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))


class IndicatorTemplate(Base):
    """A named set of indicator instances."""

    __tablename__ = "indicator_templates"
    __table_args__ = (UniqueConstraint("owner_id", "name", name="uq_indicator_templates_name"),)

    owner_id: Mapped[str] = _owner()
    id: Mapped[str] = mapped_column(String(36), primary_key=True)
    name: Mapped[str] = mapped_column(String(200))
    instances: Mapped[list[Any]] = mapped_column(JSON)
    schema_version: Mapped[int] = mapped_column(Integer)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))


class DrawingTemplate(Base):
    """A named style for one drawing tool; `is_default` marks the tool's default style."""

    __tablename__ = "drawing_templates"
    __table_args__ = (
        UniqueConstraint("owner_id", "tool_type", "name", name="uq_drawing_templates_type_name"),
    )

    owner_id: Mapped[str] = _owner()
    id: Mapped[str] = mapped_column(String(36), primary_key=True)
    tool_type: Mapped[str] = mapped_column(String(64), index=True)
    name: Mapped[str] = mapped_column(String(200))
    style: Mapped[dict[str, Any]] = mapped_column(JSON)
    is_default: Mapped[bool] = mapped_column(Boolean, default=False)
    schema_version: Mapped[int] = mapped_column(Integer)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))


class ChartTemplate(Base):
    """A named chart style/theme template."""

    __tablename__ = "chart_templates"
    __table_args__ = (UniqueConstraint("owner_id", "name", name="uq_chart_templates_name"),)

    owner_id: Mapped[str] = _owner()
    id: Mapped[str] = mapped_column(String(36), primary_key=True)
    name: Mapped[str] = mapped_column(String(200))
    data: Mapped[dict[str, Any]] = mapped_column(JSON)
    schema_version: Mapped[int] = mapped_column(Integer)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))


class Setting(Base):
    """User settings as key -> JSON value (favorites, saved defaults, UI prefs)."""

    __tablename__ = "settings"

    owner_id: Mapped[str] = _owner(primary_key=True)
    key: Mapped[str] = mapped_column(String(64), primary_key=True)
    value: Mapped[Any] = mapped_column(JSON)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))


class Note(Base):
    """A free-text note; `symbol` null = general note.

    `kind` 'note' = a Notes-panel note; 'journal' = owned by a journal entry (hidden from the
    panel's default listing)."""

    __tablename__ = "notes"

    owner_id: Mapped[str] = _owner()
    id: Mapped[str] = mapped_column(String(36), primary_key=True)
    symbol: Mapped[str | None] = mapped_column(String(32), index=True)
    text: Mapped[str] = mapped_column(Text)
    kind: Mapped[str] = mapped_column(String(16), default="note", server_default="note")
    revision: Mapped[int] = mapped_column(Integer)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))


class AiConversation(Base):
    """A saved Ask AI thread of one symbol (docs/design/roadmap-v4.md D6a). `messages` is the
    slim copy of the panel's messages (no images / undo state), cut down by the route."""

    __tablename__ = "ai_conversations"
    __table_args__ = (
        Index("ix_ai_conversations_owner_symbol", "owner_id", "symbol", "updated_at"),
    )

    owner_id: Mapped[str] = _owner()
    id: Mapped[str] = mapped_column(String(36), primary_key=True)
    symbol: Mapped[str] = mapped_column(String(64))
    title: Mapped[str] = mapped_column(String(120))
    model: Mapped[str | None] = mapped_column(String(200))
    messages: Mapped[Any] = mapped_column(JSON)
    message_count: Mapped[int] = mapped_column(Integer)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))


class Watchlist(Base):
    """A named watchlist.

    `items` = ordered [{type:'symbol',symbol} | {type:'section',id,title,collapsed}].
    """

    __tablename__ = "watchlists"

    owner_id: Mapped[str] = _owner()
    id: Mapped[str] = mapped_column(String(36), primary_key=True)
    name: Mapped[str] = mapped_column(String(200))
    items: Mapped[list[Any]] = mapped_column(JSON)
    revision: Mapped[int] = mapped_column(Integer)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))


class UserScript(Base):
    """A user-authored indicator script (docs/persistence.md).

    `manifest` = the compiled definition manifest, null if the last save did not compile.
    """

    __tablename__ = "user_scripts"

    owner_id: Mapped[str] = _owner()
    id: Mapped[str] = mapped_column(String(36), primary_key=True)
    name: Mapped[str] = mapped_column(String(100))
    source: Mapped[str] = mapped_column(Text)
    manifest: Mapped[Any | None] = mapped_column(JSON, nullable=True)
    api_version: Mapped[int] = mapped_column(Integer)
    revision: Mapped[int] = mapped_column(Integer)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))


class SymbolFlag(Base):
    """Global color flag of a symbol (one color per symbol)."""

    __tablename__ = "symbol_flags"

    owner_id: Mapped[str] = _owner(primary_key=True)
    symbol: Mapped[str] = mapped_column(String(32), primary_key=True)
    color: Mapped[str] = mapped_column(String(16))
    #: Flagged-at; reset when the color changes.
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))


# ------------------------------------------------------------------- alerts
#
# Phase 10 (docs/alerts.md §1.1). Only the API writes these tables; the Node
# service goes through REST. `alert_states` is service-owned runtime state, kept
# apart so its writes never bump `alerts.revision`.


class Alert(Base):
    """A price/indicator alert. `spec` is the validated `AlertSpec` JSON."""

    __tablename__ = "alerts"

    owner_id: Mapped[str] = _owner()
    id: Mapped[str] = mapped_column(String(36), primary_key=True)
    name: Mapped[str] = mapped_column(String(200))
    symbol: Mapped[str] = mapped_column(String(128), index=True)
    interval: Mapped[str] = mapped_column(String(16))
    prepost: Mapped[bool] = mapped_column(Boolean)
    spec: Mapped[dict[str, Any]] = mapped_column(JSON)
    schema_version: Mapped[int] = mapped_column(Integer)
    message: Mapped[str] = mapped_column(Text)
    notify: Mapped[dict[str, Any]] = mapped_column(JSON)
    #: active | paused | triggered | expired | error
    status: Mapped[str] = mapped_column(String(16), index=True)
    status_reason: Mapped[str | None] = mapped_column(String(500))
    expires_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    #: First drawing operand of `spec` (derived by the server).
    drawing_id: Mapped[str | None] = mapped_column(String(64), index=True)
    revision: Mapped[int] = mapped_column(Integer)
    fire_count: Mapped[int] = mapped_column(Integer, default=0)
    last_fired_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))


class AlertState(Base):
    """Evaluator runtime state, valid only for the alert revision it was written for."""

    __tablename__ = "alert_states"

    alert_id: Mapped[str] = mapped_column(
        String(36), ForeignKey("alerts.id", ondelete="CASCADE"), primary_key=True
    )
    revision: Mapped[int] = mapped_column(Integer)
    state: Mapped[dict[str, Any]] = mapped_column(JSON)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))


class AlertLog(Base):
    """One fire. Outlives its alert (`alert_id` is deliberately not a foreign key)."""

    __tablename__ = "alert_log"
    #: Ids of deleted entries are never used again: `Digest.alert_cursor` compares with them.
    __table_args__ = {"sqlite_autoincrement": True}

    owner_id: Mapped[str] = _owner()
    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    #: Idempotency key chosen by the service.
    fire_id: Mapped[str] = mapped_column(String(36), unique=True)
    alert_id: Mapped[str | None] = mapped_column(String(36), index=True)
    alert_name: Mapped[str] = mapped_column(String(200))
    symbol: Mapped[str] = mapped_column(String(128), index=True)
    interval: Mapped[str] = mapped_column(String(16))
    kind: Mapped[str] = mapped_column(String(8))
    fired_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), index=True)
    bar_time: Mapped[int] = mapped_column(BigInteger)
    message: Mapped[str] = mapped_column(Text)
    values: Mapped[dict[str, Any]] = mapped_column(JSON)
    delayed: Mapped[bool] = mapped_column(Boolean)
    final: Mapped[bool] = mapped_column(Boolean)
    read: Mapped[bool] = mapped_column(Boolean, default=False)


class AlertDelivery(Base):
    """Persisted outbox row: one external notification of one log entry."""

    __tablename__ = "alert_deliveries"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    #: The log entry delivered; null for a digest delivery (`digest_id` is set instead).
    log_id: Mapped[int | None] = mapped_column(
        Integer, ForeignKey("alert_log.id", ondelete="CASCADE"), index=True
    )
    #: The digest delivered (docs/digest.md); null for an alert delivery.
    digest_id: Mapped[int | None] = mapped_column(
        Integer, ForeignKey("digests.id", ondelete="CASCADE"), index=True
    )
    #: webhook | telegram | email
    channel: Mapped[str] = mapped_column(String(16))
    #: Per-alert webhook URL (null = the API's default).
    target: Mapped[str | None] = mapped_column(String(500))
    #: pending | sent | failed
    status: Mapped[str] = mapped_column(String(8))
    attempts: Mapped[int] = mapped_column(Integer, default=0)
    next_attempt_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), index=True)
    last_error: Mapped[str | None] = mapped_column(String(500))


class Digest(Base):
    """One generated digest (docs/digest.md): unique per owner, edition and day, so a restart
    or a re-run never sends it twice. `alert_cursor` is the newest `alert_log.id` it covered."""

    __tablename__ = "digests"
    __table_args__ = (UniqueConstraint("owner_id", "edition", "day", name="uq_digests_edition"),)

    owner_id: Mapped[str] = _owner()
    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    #: close | preopen
    edition: Mapped[str] = mapped_column(String(8))
    day: Mapped[date] = mapped_column(Date)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), index=True)
    subject: Mapped[str] = mapped_column(String(200))
    body: Mapped[str] = mapped_column(Text)
    #: Structured content each channel lays out (services/digest/render); NULL in older rows.
    content: Mapped[dict[str, Any] | None] = mapped_column(JSON(none_as_null=True))
    #: Which sections made it in, with their line counts.
    sections: Mapped[dict[str, Any]] = mapped_column(JSON)
    #: queued (deliveries pending) | nochannel (nowhere to send it) | empty (nothing to report;
    #: a scheduled run stores it without sending)
    status: Mapped[str] = mapped_column(String(10))
    #: Built from a `partial` screener run: a later complete run may replace it.
    partial: Mapped[bool] = mapped_column(Boolean, default=False, server_default=sa_false())
    alert_cursor: Mapped[int] = mapped_column(Integer, default=0, server_default="0")


# ----------------------------------------------------------------- screener
#
# Server-side screener (docs/design/server-screener.md §3). `screener_symbols`, `_lists` and
# `_list_members` are the universe (seeded from `screener_data/`, see
# services/screener/universe.py); `screener_snapshots` and `screener_fundamentals` are a
# provider-specific cache (wiped on a provider switch); `screens` / `screen_states` are user
# data. Percent columns hold percent (5 = 5%).


class ScreenerSymbol(Base):
    """One screenable symbol: bundled (`source` 'bundled') or added by a list/watchlist
    ('custom'). `rank` orders the tracked-set cap; `cap_static` is the bundle's cap in USD
    billions. A symbol the provider keeps rejecting is tombstoned."""

    __tablename__ = "screener_symbols"

    symbol: Mapped[str] = mapped_column(String(32), primary_key=True)
    #: stocks | etfs | crypto | commodities
    cls: Mapped[str] = mapped_column(String(12), index=True)
    name: Mapped[str] = mapped_column(String(200))
    grp: Mapped[str] = mapped_column(String(64))
    exchange: Mapped[str | None] = mapped_column(String(32))
    rank: Mapped[int] = mapped_column(Integer)
    cap_static: Mapped[float | None] = mapped_column(Float)
    #: bundled | custom
    source: Mapped[str] = mapped_column(String(8))
    fail_count: Mapped[int] = mapped_column(Integer, default=0, server_default="0")
    last_error: Mapped[str | None] = mapped_column(String(200))
    tombstoned_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))


class ScreenerList(Base):
    """A symbol list (index constituents or user-made)."""

    __tablename__ = "screener_lists"

    #: NULL = shared (bundled / admin-managed); otherwise a user's custom list.
    owner_id: Mapped[str | None] = _owner(nullable=True)
    id: Mapped[str] = mapped_column(String(36), primary_key=True)
    name: Mapped[str] = mapped_column(String(200))
    #: index | custom
    kind: Mapped[str] = mapped_column(String(8))
    #: "YYYY-MM" of the membership snapshot.
    as_of: Mapped[str] = mapped_column(String(10))
    #: bundled | upload
    source: Mapped[str] = mapped_column(String(8))
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))


class ScreenerListMember(Base):
    __tablename__ = "screener_list_members"
    __table_args__ = (Index("ix_screener_list_members_symbol", "symbol"),)

    list_id: Mapped[str] = mapped_column(
        String(36), ForeignKey("screener_lists.id", ondelete="CASCADE"), primary_key=True
    )
    symbol: Mapped[str] = mapped_column(String(32), primary_key=True)


class ScreenerSnapshot(Base):
    """Latest nightly technicals of one symbol (one row per symbol). `prev_*` hold the
    previous session's value of crossable fields."""

    __tablename__ = "screener_snapshots"

    symbol: Mapped[str] = mapped_column(String(32), primary_key=True)
    provider: Mapped[str] = mapped_column(String(16))
    #: Session date of the newest bar used.
    as_of_date: Mapped[date] = mapped_column(Date, index=True)
    #: Open time (unix s) of the newest bar used.
    bar_ts: Mapped[int] = mapped_column(BigInteger)
    computed_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    bars_count: Mapped[int] = mapped_column(Integer)
    last: Mapped[float | None] = mapped_column(Float)
    prev_close: Mapped[float | None] = mapped_column(Float)
    chg1d_pct: Mapped[float | None] = mapped_column(Float)
    gap_pct: Mapped[float | None] = mapped_column(Float)
    volume: Mapped[float | None] = mapped_column(Float)
    avg_vol30: Mapped[float | None] = mapped_column(Float)
    rel_vol: Mapped[float | None] = mapped_column(Float)
    avg_dollar_vol30: Mapped[float | None] = mapped_column(Float)
    perf_1w: Mapped[float | None] = mapped_column(Float)
    perf_1m: Mapped[float | None] = mapped_column(Float)
    perf_3m: Mapped[float | None] = mapped_column(Float)
    perf_6m: Mapped[float | None] = mapped_column(Float)
    perf_ytd: Mapped[float | None] = mapped_column(Float)
    perf_1y: Mapped[float | None] = mapped_column(Float)
    rsi14: Mapped[float | None] = mapped_column(Float)
    prev_rsi14: Mapped[float | None] = mapped_column(Float)
    sma20: Mapped[float | None] = mapped_column(Float)
    sma50: Mapped[float | None] = mapped_column(Float)
    sma200: Mapped[float | None] = mapped_column(Float)
    prev_last: Mapped[float | None] = mapped_column(Float)
    prev_sma20: Mapped[float | None] = mapped_column(Float)
    prev_sma50: Mapped[float | None] = mapped_column(Float)
    prev_sma200: Mapped[float | None] = mapped_column(Float)
    pct_vs_sma20: Mapped[float | None] = mapped_column(Float)
    pct_vs_sma50: Mapped[float | None] = mapped_column(Float)
    pct_vs_sma200: Mapped[float | None] = mapped_column(Float)
    hi52: Mapped[float | None] = mapped_column(Float)
    lo52: Mapped[float | None] = mapped_column(Float)
    pct_off_hi52: Mapped[float | None] = mapped_column(Float)
    pct_off_lo52: Mapped[float | None] = mapped_column(Float)
    new_hi52: Mapped[bool | None] = mapped_column(Boolean)
    new_lo52: Mapped[bool | None] = mapped_column(Boolean)
    atr14: Mapped[float | None] = mapped_column(Float)
    atr_pct: Mapped[float | None] = mapped_column(Float)
    #: 1 golden cross (SMA50 over SMA200), -1 death cross, null none/unknown.
    cross_state: Mapped[int | None] = mapped_column(SmallInteger)
    days_since_cross: Mapped[int | None] = mapped_column(Integer)
    #: Weekly / monthly technicals from the resampled daily bars (technicals.py docstring).
    rsi14_w: Mapped[float | None] = mapped_column(Float)
    prev_rsi14_w: Mapped[float | None] = mapped_column(Float)
    sma10_w: Mapped[float | None] = mapped_column(Float)
    sma20_w: Mapped[float | None] = mapped_column(Float)
    sma50_w: Mapped[float | None] = mapped_column(Float)
    pct_vs_sma20_w: Mapped[float | None] = mapped_column(Float)
    pct_vs_sma50_w: Mapped[float | None] = mapped_column(Float)
    rsi14_m: Mapped[float | None] = mapped_column(Float)
    prev_rsi14_m: Mapped[float | None] = mapped_column(Float)
    sma6_m: Mapped[float | None] = mapped_column(Float)
    sma12_m: Mapped[float | None] = mapped_column(Float)
    pct_vs_sma12_m: Mapped[float | None] = mapped_column(Float)


class BreadthDaily(Base):
    """Raw market-breadth counts of one universe on one session day (docs/breadth.md); the
    metrics are derived from them when read (`services/breadth/compute.py`). Instance-wide
    market data, like the screener snapshots."""

    __tablename__ = "breadth_daily"

    #: `SP500`, `NDX100`, ... or `STOCKS`.
    universe: Mapped[str] = mapped_column(String(32), primary_key=True)
    day: Mapped[date] = mapped_column(Date, primary_key=True)
    members: Mapped[int] = mapped_column(Integer)
    adv: Mapped[int] = mapped_column(Integer)
    dec: Mapped[int] = mapped_column(Integer)
    unch: Mapped[int] = mapped_column(Integer)
    above20: Mapped[int] = mapped_column(Integer)
    above50: Mapped[int] = mapped_column(Integer)
    above200: Mapped[int] = mapped_column(Integer)
    n20: Mapped[int] = mapped_column(Integer)
    n50: Mapped[int] = mapped_column(Integer)
    n200: Mapped[int] = mapped_column(Integer)
    highs: Mapped[int] = mapped_column(Integer)
    lows: Mapped[int] = mapped_column(Integer)
    n52: Mapped[int] = mapped_column(Integer)
    computed_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))


class SecTicker(Base):
    """SEC's ticker -> CIK map (`company_tickers.json`), refreshed daily (docs/sec.md).
    Instance-wide, like `breadth_daily`."""

    __tablename__ = "sec_tickers"

    #: Upper case, SEC's spelling (`BRK-B`).
    ticker: Mapped[str] = mapped_column(String(16), primary_key=True)
    cik: Mapped[int] = mapped_column(Integer, index=True)
    name: Mapped[str] = mapped_column(String(200))
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))


class InsiderTrade(Base):
    """One Form 4 transaction line of an issuer (docs/sec.md). Instance-wide market data."""

    __tablename__ = "insider_trades"
    __table_args__ = (Index("ix_insider_trades_cik_trade_date", "cik", "trade_date"),)

    accession: Mapped[str] = mapped_column(String(24), primary_key=True)
    #: Line number inside the filing (non-derivative lines first).
    seq: Mapped[int] = mapped_column(Integer, primary_key=True)
    #: The issuer's CIK.
    cik: Mapped[int] = mapped_column(Integer)
    filed: Mapped[date] = mapped_column(Date)
    trade_date: Mapped[date] = mapped_column(Date)
    owner: Mapped[str] = mapped_column(String(400))
    #: Reporting owners' CIKs and the period of report: a 4/A replaces the filing sharing both.
    owner_key: Mapped[str] = mapped_column(String(200), server_default="")
    period: Mapped[date | None] = mapped_column(Date)
    #: A Form 4/A: replaces the earlier filings of the same owners and period.
    amendment: Mapped[bool] = mapped_column(Boolean, server_default=sa_false())
    role: Mapped[str] = mapped_column(String(400))
    code: Mapped[str] = mapped_column(String(4))
    acquired: Mapped[bool] = mapped_column(Boolean)
    shares: Mapped[float] = mapped_column(Float)
    price: Mapped[float | None] = mapped_column(Float)
    owned_after: Mapped[float | None] = mapped_column(Float)
    derivative: Mapped[bool] = mapped_column(Boolean)


class SecSkippedFiling(Base):
    """A filing that cannot yield trades (unreadable, refused, no usable line), remembered so it
    is fetched once."""

    __tablename__ = "sec_skipped_filings"

    accession: Mapped[str] = mapped_column(String(24), primary_key=True)
    cik: Mapped[int] = mapped_column(Integer, index=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))


class SecFetchState(Base):
    """When the filings of one issuer were last checked at EDGAR."""

    __tablename__ = "sec_fetch_state"

    cik: Mapped[int] = mapped_column(Integer, primary_key=True)
    #: None until a refresh has completed.
    checked_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    last_accession: Mapped[str | None] = mapped_column(String(24))
    #: The oldest filing date the stored filings reach back to.
    covered_since: Mapped[date | None] = mapped_column(Date)
    #: The last failed attempt; no new one for a few minutes.
    last_attempt: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    #: When the filings feed (`sec_filings`) of this issuer was last refreshed.
    filings_checked_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class SecFiling(Base):
    """One filing of the feed (10-K, 8-K, ...; not Forms 3 / 4 / 5). Instance-wide."""

    __tablename__ = "sec_filings"
    __table_args__ = (Index("ix_sec_filings_cik_filed", "cik", "filed"),)

    accession: Mapped[str] = mapped_column(String(24), primary_key=True)
    cik: Mapped[int] = mapped_column(Integer)
    form: Mapped[str] = mapped_column(String(20))
    filed: Mapped[date] = mapped_column(Date)
    accepted_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    report_date: Mapped[date | None] = mapped_column(Date)
    primary_doc: Mapped[str] = mapped_column(String(255))
    description: Mapped[str | None] = mapped_column(String(200))
    #: 8-K item numbers as SEC lists them (`2.02,9.01`).
    items: Mapped[str | None] = mapped_column(String(200))


class FilingAlert(Base):
    """A user's "new filing" alert on one symbol (docs/sec.md). Evaluated by the API's
    `FilingAlertJob`, not by the alerts service, so apart from the price `alerts`."""

    __tablename__ = "filing_alerts"
    __table_args__ = (UniqueConstraint("owner_id", "symbol", name="uq_filing_alerts_symbol"),)

    owner_id: Mapped[str] = _owner()
    id: Mapped[str] = mapped_column(String(36), primary_key=True)
    symbol: Mapped[str] = mapped_column(String(128))
    cik: Mapped[int] = mapped_column(Integer, index=True)
    #: Group names (`periodic`, `current`, ...).
    groups: Mapped[list[str]] = mapped_column(JSON)
    notify: Mapped[dict[str, Any]] = mapped_column(JSON)
    active: Mapped[bool] = mapped_column(Boolean)
    #: Filings accepted after this instant may fire: set at creation, on reactivation and when
    #: groups are added (no backfill).
    since: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    #: The newest filing announced; the job also looks one day behind it for late arrivals.
    cursor: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    #: Announced filings of the look-back window: accession -> arrival time (ISO). The alert
    #: log cannot tell, the user may clear it. NULL: no pass has recorded them yet.
    announced: Mapped[dict[str, str] | None] = mapped_column(JSON(none_as_null=True))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))


class F13Filer(Base):
    """A 13F filer (institutional manager) named in the stored holder rows (docs/sec.md)."""

    __tablename__ = "f13_filers"

    #: Generation of the ingest that wrote the row; readers use the one `sec_13f_state` names.
    gen: Mapped[int] = mapped_column(Integer, primary_key=True)
    cik: Mapped[int] = mapped_column(Integer, primary_key=True)
    name: Mapped[str] = mapped_column(String(200))


class F13Security(Base):
    """One security's 13F totals for a report period (docs/sec.md). Instance-wide; an ingest
    writes its rows under a new `gen`, the state naming that generation is written last and the
    other generations are deleted with it."""

    __tablename__ = "f13_securities"

    gen: Mapped[int] = mapped_column(Integer, primary_key=True)
    period: Mapped[date] = mapped_column(Date)
    cusip: Mapped[str] = mapped_column(String(9), primary_key=True)
    issuer: Mapped[str] = mapped_column(String(200))
    title: Mapped[str] = mapped_column(String(100))
    holders: Mapped[int] = mapped_column(Integer)
    shares: Mapped[float] = mapped_column(Float)
    value: Mapped[float] = mapped_column(Float)
    holders_prev: Mapped[int] = mapped_column(Integer)
    shares_prev: Mapped[float] = mapped_column(Float)
    new: Mapped[int] = mapped_column(Integer)
    closed: Mapped[int] = mapped_column(Integer)
    increased: Mapped[int] = mapped_column(Integer)
    decreased: Mapped[int] = mapped_column(Integer)


class F13Holder(Base):
    """The largest holders of a security in a period (top 50 by shares) and its largest closed
    positions (shares 0, `prev_shares` > 0)."""

    __tablename__ = "f13_holders"

    gen: Mapped[int] = mapped_column(Integer, primary_key=True)
    period: Mapped[date] = mapped_column(Date)
    cusip: Mapped[str] = mapped_column(String(9), primary_key=True)
    filer_cik: Mapped[int] = mapped_column(Integer, primary_key=True)
    shares: Mapped[float] = mapped_column(Float)
    value: Mapped[float] = mapped_column(Float)
    prev_shares: Mapped[float] = mapped_column(Float)
    #: 1-based position among the holders (or among the closed positions) of the security.
    rank: Mapped[int] = mapped_column(Integer)


class SecCusip(Base):
    """A ticker's CUSIP for the 13F lookup. `cusip` is NULL (source `none`) while unresolved."""

    __tablename__ = "sec_cusips"

    ticker: Mapped[str] = mapped_column(String(16), primary_key=True)
    cusip: Mapped[str | None] = mapped_column(String(9))
    #: `13g`, `name`, `ambiguous`, `manual` or `none`.
    source: Mapped[str] = mapped_column(String(10))
    checked_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))


class ScreenerFundamental(Base):
    """Quote-extras (refreshed nightly) and `info` fields (weekly) of one symbol."""

    __tablename__ = "screener_fundamentals"

    symbol: Mapped[str] = mapped_column(String(32), primary_key=True)
    provider: Mapped[str] = mapped_column(String(16))
    mcap: Mapped[float | None] = mapped_column(Float)
    pe: Mapped[float | None] = mapped_column(Float)
    fwd_pe: Mapped[float | None] = mapped_column(Float)
    eps_ttm: Mapped[float | None] = mapped_column(Float)
    div_yield_pct: Mapped[float | None] = mapped_column(Float)
    beta: Mapped[float | None] = mapped_column(Float)
    shares_out: Mapped[float | None] = mapped_column(Float)
    sector: Mapped[str | None] = mapped_column(String(64))
    industry: Mapped[str | None] = mapped_column(String(100))
    next_earnings_ts: Mapped[int | None] = mapped_column(BigInteger)
    #: Next ex-dividend date (unix seconds UTC), when the provider reports one.
    ex_dividend_ts: Mapped[int | None] = mapped_column(BigInteger)
    quote_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    info_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class ScreenerInsider(Base):
    """The 90-day insider summary of one stock (docs/sec.md), filled by the insider sweep from
    the stored Form 4 rows. Instance-wide; untouched by provider fundamentals wipes."""

    __tablename__ = "screener_insiders"

    symbol: Mapped[str] = mapped_column(String(32), primary_key=True)
    cik: Mapped[int] = mapped_column(Integer)
    net_value: Mapped[float] = mapped_column(Float)
    net_shares: Mapped[float] = mapped_column(Float)
    buyers: Mapped[int] = mapped_column(Integer)
    sellers: Mapped[int] = mapped_column(Integer)
    buys: Mapped[int] = mapped_column(Integer)
    sells: Mapped[int] = mapped_column(Integer)
    as_of: Mapped[date] = mapped_column(Date)
    computed_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))


class ScreenerRun(Base):
    """Bookkeeping of one job run (newest 200 kept)."""

    __tablename__ = "screener_runs"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    #: snapshot | fundamentals
    kind: Mapped[str] = mapped_column(String(16))
    #: schedule | manual
    trigger: Mapped[str] = mapped_column(String(10))
    provider: Mapped[str] = mapped_column(String(16))
    target_date: Mapped[date] = mapped_column(Date)
    #: running | done | partial | aborted | failed
    status: Mapped[str] = mapped_column(String(10))
    total: Mapped[int] = mapped_column(Integer)
    done: Mapped[int] = mapped_column(Integer)
    failed: Mapped[int] = mapped_column(Integer)
    tokens: Mapped[int] = mapped_column(Integer)
    started_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), index=True)
    finished_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    error: Mapped[str | None] = mapped_column(String(500))


class MacroEventRow(Base):
    """One US economic release (docs/calendar.md). Instance-wide: no owner."""

    __tablename__ = "macro_events"

    source: Mapped[str] = mapped_column(String(16), primary_key=True)
    slug: Mapped[str] = mapped_column(String(40), primary_key=True)
    #: Unix seconds UTC.
    t: Mapped[int] = mapped_column(BigInteger, primary_key=True, index=True)
    title: Mapped[str] = mapped_column(String(120))
    period: Mapped[str | None] = mapped_column(String(80))
    impact: Mapped[str] = mapped_column(String(8))


class OfficialObservation(Base):
    """One published value of a `STATS:` series, downloaded by this installation
    (docs/statistics.md). A cache: deleted when its area is unticked."""

    __tablename__ = "official_observations"

    series: Mapped[str] = mapped_column(String(32), primary_key=True)
    #: Unix seconds UTC of the period's first day.
    t: Mapped[int] = mapped_column(BigInteger, primary_key=True)
    value: Mapped[float] = mapped_column(Float)


class OfficialSeries(Base):
    """When a downloaded `STATS:` series was fetched and is to be checked again."""

    __tablename__ = "official_series"

    series: Mapped[str] = mapped_column(String(32), primary_key=True)
    fetched_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    next_check_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    #: Failed checks in a row.
    failures: Mapped[int] = mapped_column(Integer)
    error: Mapped[str | None] = mapped_column(String(200))
    #: App version and the agency's mark of the stored answer, to ask only for a newer one.
    validator: Mapped[str | None] = mapped_column(String(250))


class OfficialSource(Base):
    """Requests made to a statistics agency today, and any pause it asked for."""

    __tablename__ = "official_sources"

    source: Mapped[str] = mapped_column(String(16), primary_key=True)
    day: Mapped[date] = mapped_column(Date)
    used: Mapped[int] = mapped_column(Integer)
    blocked_until: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    #: 429 answers in a row.
    refusals: Mapped[int] = mapped_column(Integer)
    last_success_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    last_error: Mapped[str | None] = mapped_column(String(200))


class JobLease(Base):
    """Cross-process lease of a background job (one holder at a time)."""

    __tablename__ = "job_leases"

    name: Mapped[str] = mapped_column(String(32), primary_key=True)
    owner: Mapped[str] = mapped_column(String(64))
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))


class BackupRun(Base):
    """Bookkeeping of one scheduled-backup run (newest 100 kept; docs/design/scheduled-backups.md).
    Server-wide, not user data: no owner."""

    __tablename__ = "backup_runs"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    started_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), index=True)
    finished_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    #: schedule | manual
    trigger: Mapped[str] = mapped_column(String(10))
    #: running | ok | partial | failed
    status: Mapped[str] = mapped_column(String(10))
    file_name: Mapped[str | None] = mapped_column(String(80))
    size: Mapped[int | None] = mapped_column(BigInteger)
    #: Per-target outcomes: [{"target": "local", "ok": true, "error": null, "deleted": 0}, ...]
    results: Mapped[list[dict[str, Any]] | None] = mapped_column(JSON)
    #: Sanitized (never holds a passphrase or key).
    error: Mapped[str | None] = mapped_column(String(500))


class Screen(Base):
    """A saved screen. `spec` is the validated `ScreenSpec` JSON; `alert` the optional
    alert config (null = no alert)."""

    __tablename__ = "screens"

    owner_id: Mapped[str] = _owner()
    id: Mapped[str] = mapped_column(String(36), primary_key=True)
    name: Mapped[str] = mapped_column(String(200))
    spec: Mapped[dict[str, Any]] = mapped_column(JSON)
    schema_version: Mapped[int] = mapped_column(Integer)
    alert: Mapped[dict[str, Any] | None] = mapped_column(JSON, nullable=True)
    revision: Mapped[int] = mapped_column(Integer)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))


class ScreenState(Base):
    """Members of a screen at its last evaluation (to detect entries for alerts)."""

    __tablename__ = "screen_states"

    screen_id: Mapped[str] = mapped_column(
        String(36), ForeignKey("screens.id", ondelete="CASCADE"), primary_key=True
    )
    as_of: Mapped[date] = mapped_column(Date)
    members: Mapped[Any] = mapped_column(JSON)  # {"members": [...], "seen": [...]}; legacy: list
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))


class ScreenerScriptColumn(Base):
    """One plot output of a saved script, evaluated over the screener universe by the alerts
    service (docs/screener.md). `done_key` names the stored values that scans read; the claim
    columns describe the newest run handed to the service."""

    __tablename__ = "screener_script_columns"

    owner_id: Mapped[str] = _owner()
    id: Mapped[str] = mapped_column(String(36), primary_key=True)
    #: No foreign key: a column outlives its deleted script (and then shows an error).
    script_id: Mapped[str] = mapped_column(String(36))
    output: Mapped[str] = mapped_column(String(64))
    inputs: Mapped[dict[str, Any]] = mapped_column(JSON)
    name: Mapped[str] = mapped_column(String(60))
    done_key: Mapped[str | None] = mapped_column(String(64))
    computed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    failed: Mapped[int] = mapped_column(Integer)
    claim_key: Mapped[str | None] = mapped_column(String(64))
    #: running | error | null (no run going or failed)
    status: Mapped[str | None] = mapped_column(String(16))
    #: When the run was handed out or last reported; for `error`, when it failed.
    claimed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    #: Failed attempts of `claim_key`.
    attempts: Mapped[int] = mapped_column(Integer)
    error: Mapped[str | None] = mapped_column(String(500))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))


class ScreenerScriptValue(Base):
    """A script column's value (and previous bar's value) of one symbol, per run key."""

    __tablename__ = "screener_script_values"

    owner_id: Mapped[str] = _owner(primary_key=True)
    column_id: Mapped[str] = mapped_column(
        String(36),
        ForeignKey("screener_script_columns.id", ondelete="CASCADE"),
        primary_key=True,
    )
    key: Mapped[str] = mapped_column(String(64), primary_key=True)
    symbol: Mapped[str] = mapped_column(String(32), primary_key=True)
    value: Mapped[float | None] = mapped_column(Float)
    prev: Mapped[float | None] = mapped_column(Float)


# ---------------------------------------------------------------- portfolio
#
# Portfolio + trade journal (docs/design/portfolio.md). Storage and validation only: the
# ledger / P&L math lives in `packages/portfolio`. Amounts are doubles; times are UTC.


class Portfolio(Base):
    """A named portfolio (transactions and journal entries hang off it)."""

    __tablename__ = "portfolios"

    owner_id: Mapped[str] = _owner()
    id: Mapped[str] = mapped_column(String(36), primary_key=True)
    name: Mapped[str] = mapped_column(String(80))
    base_currency: Mapped[str] = mapped_column(String(3))
    #: Benchmark symbol; null = none.
    benchmark: Mapped[str | None] = mapped_column(String(32))
    #: fifo | average
    cost_method: Mapped[str] = mapped_column(String(8))
    #: Rebalancing targets {level, weights, bandPct}; null = none.
    targets: Mapped[dict[str, Any] | None] = mapped_column(JSON, nullable=True)
    revision: Mapped[int] = mapped_column(Integer)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))


class PortfolioTransaction(Base):
    """One ledger row. Which fields are set depends on `kind` (see `userdata/portfolio.py`)."""

    __tablename__ = "portfolio_transactions"
    __table_args__ = (
        UniqueConstraint(
            "portfolio_id", "external_id", name="uq_portfolio_transactions_portfolio_external"
        ),
        UniqueConstraint("portfolio_id", "seq", name="uq_portfolio_transactions_portfolio_seq"),
        Index("ix_portfolio_transactions_portfolio_time_seq", "portfolio_id", "time", "seq"),
    )

    id: Mapped[str] = mapped_column(String(36), primary_key=True)
    portfolio_id: Mapped[str] = mapped_column(
        String(36), ForeignKey("portfolios.id", ondelete="CASCADE")
    )
    #: Insertion order within the portfolio (1-based, assigned app-side); breaks `time` ties so
    #: same-timestamp rows (a buy then a sell) always replay in the order they were recorded.
    seq: Mapped[int] = mapped_column(Integer)
    #: buy | sell | dividend | split | fee | interest | cashIn | cashOut
    kind: Mapped[str] = mapped_column(String(12))
    time: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    symbol: Mapped[str | None] = mapped_column(String(32))
    quantity: Mapped[float | None] = mapped_column(Float)
    price: Mapped[float | None] = mapped_column(Float)
    amount: Mapped[float | None] = mapped_column(Float)
    fee: Mapped[float] = mapped_column(Float, default=0.0, server_default="0")
    currency: Mapped[str] = mapped_column(String(3))
    note: Mapped[str | None] = mapped_column(String(2000))
    #: manual | import:<broker>
    source: Mapped[str] = mapped_column(String(40))
    #: Broker-side id; unique per portfolio (import dedupe).
    external_id: Mapped[str | None] = mapped_column(String(128))
    import_batch: Mapped[str | None] = mapped_column(String(36))
    revision: Mapped[int] = mapped_column(Integer)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))


class BrokerConnection(Base):
    """A read-only broker sync connection of a portfolio (docs/design/roadmap-v4.md D5c). The
    credentials are one AES-GCM sealed blob (`services/brokers/secretbox.py`), never returned."""

    __tablename__ = "broker_connections"

    owner_id: Mapped[str] = _owner()
    id: Mapped[str] = mapped_column(String(36), primary_key=True)
    portfolio_id: Mapped[str] = mapped_column(
        String(36), ForeignKey("portfolios.id", ondelete="CASCADE"), index=True
    )
    #: alpaca | ibkr
    broker: Mapped[str] = mapped_column(String(16))
    label: Mapped[str] = mapped_column(String(80))
    #: Non-secret settings: {paper} (alpaca), {queryId} (ibkr).
    config: Mapped[dict[str, Any]] = mapped_column(JSON)
    secret_enc: Mapped[str] = mapped_column(Text)
    #: Last 4 characters of the main secret, for display.
    secret_hint: Mapped[str | None] = mapped_column(String(8))
    auto_sync: Mapped[bool] = mapped_column(Boolean, default=False, server_default=sa_false())
    #: Alpaca: ISO date of the newest activity synced.
    cursor: Mapped[str | None] = mapped_column(String(40))
    last_sync_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    #: ok | error
    last_status: Mapped[str | None] = mapped_column(String(8))
    last_error: Mapped[str | None] = mapped_column(String(500))
    last_batch: Mapped[str | None] = mapped_column(String(36))
    last_result: Mapped[dict[str, Any] | None] = mapped_column(JSON, nullable=True)
    #: When the user last pressed Sync (manual rate limit); jobs do not touch it.
    last_manual_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    #: The same for previews (dry runs), which have a shorter gap.
    last_dry_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))


class JournalEntry(Base):
    """A trade-journal entry; its text lives in the linked `notes` row."""

    __tablename__ = "journal_entries"
    __table_args__ = (
        CheckConstraint(
            "status IN ('planned', 'filled', 'cancelled')", name="ck_journal_entries_status"
        ),
        CheckConstraint("side IN ('long', 'short')", name="ck_journal_entries_side"),
    )

    id: Mapped[str] = mapped_column(String(36), primary_key=True)
    portfolio_id: Mapped[str] = mapped_column(
        String(36), ForeignKey("portfolios.id", ondelete="CASCADE"), index=True
    )
    transaction_id: Mapped[str | None] = mapped_column(
        String(36), ForeignKey("portfolio_transactions.id", ondelete="SET NULL"), index=True
    )
    symbol: Mapped[str | None] = mapped_column(String(32))
    note_id: Mapped[str | None] = mapped_column(
        String(36), ForeignKey("notes.id", ondelete="SET NULL"), index=True
    )
    setup: Mapped[str | None] = mapped_column(String(80))
    tags: Mapped[list[Any]] = mapped_column(JSON)
    #: Initial stop price (drives R).
    stop: Mapped[float | None] = mapped_column(Float)
    #: Manual R override.
    r_multiple: Mapped[float | None] = mapped_column(Float)
    #: planned | filled | cancelled; NULL = ordinary entry.
    status: Mapped[str | None] = mapped_column(String(16))
    #: long | short (plan entries).
    side: Mapped[str | None] = mapped_column(String(8))
    entry_price: Mapped[float | None] = mapped_column(Float)
    target: Mapped[float | None] = mapped_column(Float)
    quantity: Mapped[float | None] = mapped_column(Float)
    revision: Mapped[int] = mapped_column(Integer)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))


class JournalScreenshot(Base):
    """The one image attached to a journal entry."""

    __tablename__ = "journal_screenshots"

    entry_id: Mapped[str] = mapped_column(
        String(36), ForeignKey("journal_entries.id", ondelete="CASCADE"), primary_key=True
    )
    mime: Mapped[str] = mapped_column(String(16))
    data: Mapped[bytes] = mapped_column(LargeBinary)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))


class ApiToken(Base):
    """A bearer token for the MCP endpoint (docs/design/mcp-server.md). Only the SHA-256 hex of
    the token is stored (`tg_mcp_` + 32 random bytes: the plaintext is shown once, at creation).
    `revoked_at` is a soft delete; a token is usable until it is revoked or `expires_at`."""

    __tablename__ = "api_tokens"

    owner_id: Mapped[str] = _owner()
    id: Mapped[str] = mapped_column(String(36), primary_key=True)
    name: Mapped[str] = mapped_column(String(80))
    token_hash: Mapped[str] = mapped_column(String(64), unique=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    #: Rewritten at most once a minute per token.
    last_used_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    expires_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    revoked_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


#: Top-level user-data models: every ORM statement on them is scoped to a session's owner
#: (`ownership.py`). Children (`alert_states`, `alert_deliveries`, `screen_states`,
#: `portfolio_transactions`, `journal_*`, `screener_script_values`) are reached through an owned
#: parent.
OWNED_MODELS: tuple[type[Base], ...] = (
    Layout,
    DrawingRow,
    IndicatorTemplate,
    DrawingTemplate,
    ChartTemplate,
    Setting,
    Note,
    AiConversation,
    Watchlist,
    UserScript,
    SymbolFlag,
    Alert,
    AlertLog,
    Screen,
    Portfolio,
    ScreenerList,
    ApiToken,
    Digest,
    FilingAlert,
    BrokerConnection,
    ScreenerScriptColumn,
)
#: Owned models whose `owner_id` may be NULL: shared rows every user can read (admins write).
SHARED_OWNED_MODELS: tuple[type[Base], ...] = (ScreenerList,)

from . import ownership as _ownership  # noqa: E402  (needs the models above)

_ownership.install(OWNED_MODELS, SHARED_OWNED_MODELS)
