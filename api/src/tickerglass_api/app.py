import asyncio
import logging
import math
import time
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from typing import Any

from fastapi import APIRouter, FastAPI, Request
from fastapi.encoders import jsonable_encoder
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.middleware.gzip import GZipMiddleware
from fastapi.responses import JSONResponse
from sqlalchemy.orm import sessionmaker
from starlette.routing import Route

from . import __version__
from .accounts import Accounts
from .auth import (
    USERNAME_MAX_FAILURES,
    Authenticator,
    AuthMiddleware,
    LoginLimiter,
    parse_networks,
    session_secret,
)
from .auth_oidc import OidcClient
from .backups.restore import ApplyResult, ServerLock, rollback_applied, startup_restore
from .backups.runner import BackupService
from .backups.scheduler import BackupScheduler
from .db import make_engine, run_migrations, sqlite_path
from .desktop_guard import DesktopGuard
from .live import LiveHub, LiveSource, Poller
from .logredact import install_log_redaction
from .mcp.gate import McpGate
from .mcp.switch import LazyEndpoint, McpSwitch
from .mcp.switch import load_enabled as load_mcp_enabled
from .metrics import Metrics, MetricsMiddleware
from .notifications.channel_config import load_channel_configs
from .notifications.dispatcher import Dispatcher
from .ownership import system_session
from .providers.base import (
    MarketDataProvider,
    ProviderError,
    ProviderNotConfigured,
    ProviderUnsupported,
    RateLimited,
    SymbolNotFound,
    UpstreamUnavailable,
)
from .providers.registry import PROVIDERS, ProviderSpec, env_cache_source, is_configured
from .routes import (
    ai,
    ai_conversations,
    alerts,
    auth,
    backups,
    bars,
    breadth,
    brokers,
    cache,
    calendar,
    digest,
    drawings,
    filing_alerts,
    hotlists,
    layouts,
    live,
    local,
    market,
    mcp_tokens,
    notes,
    orderflow,
    orderflow_sources,
    peers,
    portfolio,
    providers,
    screener,
    screener_scripts,
    screens,
    sec,
    server,
    statistics,
    symbols,
    templates,
    transfer,
    user_scripts,
    user_settings,
    users,
    watchlists,
)
from .routes import health as health_routes
from .routes import metrics as metrics_routes
from .services.archive import HistoryArchive
from .services.archive_config import load_archive_config
from .services.breadth.store import BreadthStore
from .services.brokers.job import BrokerSyncJob
from .services.brokers.secretbox import make_box
from .services.brokers.sync import BrokerService
from .services.cache_gate import CacheGate, CacheRetired
from .services.cache_source import ensure_cache_source
from .services.digest.job import DigestJob
from .services.local import LocalStore
from .services.macro.job import MacroJob
from .services.official.service import AreaNotSelected, OfficialService
from .services.orderflow.history import History
from .services.orderflow.hub import FlowHub
from .services.orderflow.sources.service import SourceService
from .services.provider_choice import SelectedBy, env_choice, resolve_startup_provider
from .services.provider_config import load_into_registry
from .services.screener.universe import seed_bundle
from .services.sec.alert_job import FilingAlertJob
from .services.sec.base import CikLocks
from .services.sec.filings import FilingsService
from .services.sec.holders import HoldersService
from .services.sec.holders_job import HoldersJob
from .services.sec.insider_sweep import InsiderSweepJob
from .services.sec.insiders import InsiderService
from .services.stats import CacheStats
from .settings import Settings, get_settings
from .stack import (
    ProviderRuntime as ProviderRuntime,  # re-exported: routes and tests import it from here
)
from .stack import (
    ProviderSwitcher,
    build_stack,
    install,
    live_config,
)
from .stack import build_runtime as build_runtime  # re-exported (tests)
from .static_web import add_static_web

log = logging.getLogger(__name__)


def _finite(value: Any) -> Any:
    """Replace inf/NaN (e.g. `1e999` echoed back in a 422's `input`) so the response encodes."""
    if isinstance(value, float) and not math.isfinite(value):
        return str(value)
    if isinstance(value, dict):
        return {k: _finite(v) for k, v in value.items()}
    if isinstance(value, list):
        return [_finite(v) for v in value]
    return value


def create_app(
    provider: MarketDataProvider | None = None,
    database_url: str | None = None,
    live_source: LiveSource | None = None,
    live_poller: Poller | None = None,
    settings_override: Settings | None = None,
) -> FastAPI:
    settings = settings_override or get_settings()
    install_log_redaction()  # also covers `uvicorn tickerglass_api.app:app` run directly
    db_url = database_url or settings.database_url
    if db_url != settings.database_url:
        # Keep settings coherent with the engine (auth's secret file and the server
        # routes read database_url): a `database_url` argument wins over the settings.
        settings = settings.model_copy(update={"database_url": db_url})
    if provider is None and settings.market_provider not in PROVIDERS:
        raise ValueError(
            f"unknown MARKET_PROVIDER {settings.market_provider!r}; valid: {', '.join(PROVIDERS)}"
        )

    @asynccontextmanager
    async def lifespan(app: FastAPI) -> AsyncIterator[None]:
        app.state.started_at = time.time()
        db_file = sqlite_path(db_url)
        server_lock: ServerLock | None = None
        applied: ApplyResult | None = None
        if db_file is not None:
            data_dir = db_file.resolve().parent
            data_dir.mkdir(parents=True, exist_ok=True)
            # Held for the server's lifetime: `tickerglass-api backup restore --apply-now` only
            # proceeds when it can take it, i.e. when no server is running.
            server_lock = ServerLock(data_dir)
            # Cleaning the work folder and applying a staged restore (before the migrations,
            # which then upgrade an older backup) only happen while holding the lock.
            applied = startup_restore(db_file, server_lock)
        try:
            run_migrations(db_url)
        except Exception as exc:
            if applied is not None and applied.status == "applied" and db_file is not None:
                rollback_applied(db_file, applied, exc)
            if server_lock is not None:
                server_lock.release()
            raise
        engine = make_engine(db_url)
        app.state.engine = engine
        # Imported bars: independent of the provider, so not part of the market stack.
        app.state.local_store = LocalStore(engine)
        app.state.breadth_store = BreadthStore(engine)
        app.state.official = OfficialService.shared(engine)
        sec_locks = CikLocks()  # one refresh per issuer, whichever SEC feature asks
        app.state.insiders = InsiderService(engine, settings, locks=sec_locks)
        app.state.filings = FilingsService(engine, settings, locks=sec_locks)
        app.state.holders = HoldersService(engine, settings, locks=sec_locks)
        app.state.sessionmaker = sessionmaker(engine, expire_on_commit=False)
        accounts = Accounts(app.state.sessionmaker, settings)
        accounts.startup()
        app.state.accounts = accounts
        if authenticator is not None:
            authenticator.accounts = accounts
        with system_session(app.state.sessionmaker) as seed_session, seed_session.begin():
            seed_bundle(seed_session, settings)
        # Keys entered in the app, before the first provider is built.
        load_into_registry(engine)
        # Notification channels entered in the app, before anything delivers.
        app.state.channel_box = make_box(settings)
        load_channel_configs(engine, app.state.channel_box)
        stats = CacheStats()
        app.state.cache_stats = stats
        gate = CacheGate()
        app.state.cache_gate = gate
        spec: ProviderSpec | None = None
        selected_by: SelectedBy = env_choice(settings)
        if provider is None:
            # MARKET_PROVIDER, or the provider last picked in the app (see provider_choice).
            provider_id, selected_by = resolve_startup_provider(engine, settings, is_configured)
            spec = PROVIDERS[provider_id]
            # Cached bars and metadata belong to the provider (and variant of it: the crypto
            # exchange, a data feed) that fetched them.
            source = env_cache_source(spec)
            if source is not None:
                ensure_cache_source(engine, source)
        # Bars kept permanently (switched on in the app, or ARCHIVE_ENABLED); like the
        # imported ones, instance-wide.
        archive_config = load_archive_config(engine, settings)
        archive = HistoryArchive(
            engine, enabled=archive_config.enabled, max_rows=archive_config.max_rows
        )
        app.state.archive = archive
        stack = build_stack(
            spec,
            settings,
            engine=engine,
            stats=stats,
            gate=gate,
            generation=gate.generation,
            hub=lambda: app.state.live_hub,
            selected_by=selected_by,
            provider=provider,
            live_source=live_source,
            archive=archive,
        )
        install(app, stack)
        if stack.archive is not None:
            # Before anything runs (pruning included): what is cached already is kept too.
            try:
                stack.archive.seed()
            except Exception:
                # The server works without the copy; new fetches are still archived.
                log.exception("could not copy the cached bars into the history archive")
        app.state.live_hub = LiveHub(**live_config(stack, live_poller))
        app.state.live_hub.bind_loop(asyncio.get_running_loop())
        # Order books and trades: independent of the provider; idle until someone watches
        # (or a symbol is on the record list).
        flow = FlowHub(engine)
        app.state.orderflow = flow
        app.state.orderflow_history = History(flow)
        # Stock sources connected in the app; the one in force is set before the hub starts.
        app.state.orderflow_sources = SourceService(engine, app.state.channel_box, flow, accounts)
        app.state.orderflow_sources.load()
        await app.state.orderflow_sources.reconcile()  # an owner disabled or gone meanwhile
        app.state.live_hub.kick_listeners.append(app.state.orderflow_sources.user_changed)
        app.state.live_hub.kick_listeners.append(flow.kick)
        await flow.start()
        app.state.alerts_service = alerts.ServiceState()
        dispatcher = Dispatcher(
            app.state.sessionmaker,
            stack.runtime.settings,
            app.state.live_hub,
            metrics=app.state.metrics,
        )
        app.state.dispatcher = dispatcher
        dispatcher.start()
        digest_job = DigestJob(
            engine,
            settings,
            dispatcher=lambda: app.state.dispatcher,
            ai_runtime=lambda: ai.runtime_of(app.state),
            cloud_allowed=ai.cloud_allowed,
        )
        app.state.digest = digest_job
        digest_job.start()
        filing_job = FilingAlertJob(
            engine,
            settings,
            filings=lambda: app.state.filings,
            hub=lambda: app.state.live_hub,
            dispatcher=lambda: app.state.dispatcher,
        )
        app.state.filing_alerts = filing_job
        filing_job.start()
        broker_service = BrokerService(engine, settings)
        app.state.brokers = broker_service
        broker_job = BrokerSyncJob(engine, settings, lambda: app.state.brokers)
        app.state.broker_sync = broker_job
        broker_job.start()
        holders_job = HoldersJob(engine, settings, holders=lambda: app.state.holders)
        app.state.holders_job = holders_job
        holders_job.start()
        sweep_job = InsiderSweepJob(engine, settings, insiders=lambda: app.state.insiders)
        app.state.insider_sweep = sweep_job
        sweep_job.start()
        macro_job = MacroJob(engine, settings)
        app.state.macro = macro_job
        macro_job.start()
        switcher = ProviderSwitcher(
            app,
            engine,
            gate,
            stats,
            live_poller=live_poller,
            switching_enabled=settings.provider_switching,
            cooldown_s=settings.provider_switch_cooldown_s,
            archive=archive,
        )
        app.state.switcher = switcher
        await switcher.start_current()
        backup_service = BackupService(engine, settings)
        backup_service.load_config(app.state.channel_box)
        app.state.backups = backup_service
        backup_scheduler = BackupScheduler(backup_service)
        app.state.backup_scheduler = backup_scheduler
        backup_scheduler.start()
        mcp_switch = McpSwitch(app)
        app.state.mcp_switch = mcp_switch
        await mcp_switch.set(load_mcp_enabled(engine, settings.mcp_enabled))
        app.state.ready = True  # `GET /api/health/ready`
        yield
        app.state.ready = False
        await mcp_switch.set(False)
        await backup_scheduler.stop()
        await asyncio.to_thread(backup_service.join, 10)
        await macro_job.stop()
        await sweep_job.stop()
        await holders_job.stop()
        await filing_job.stop()
        await broker_job.stop()
        await digest_job.stop()
        await dispatcher.stop()
        await flow.stop()  # saves its minutes, so before the engine goes
        # First: waits for a switch in progress (it holds the switcher's lock) and refuses
        # later ones, so none can hand the hub a new upstream after the hub is closed.
        # Stops the maintenance and drops queued refreshes (a running one finishes on its
        # own thread).
        await switcher.close()
        await app.state.live_hub.close()
        await asyncio.to_thread(app.state.official.close)
        engine.dispose()
        if server_lock is not None:
            server_lock.release()

    app = FastAPI(title="TickerGlass API", version=__version__, lifespan=lifespan)
    # Ask AI: resolved on first use (the in-app settings live in the database).
    app.state.ai_runtime = None
    app.state.ai_active = set()
    app.state.mcp = None  # the MCP runtime while it is on, see `mcp/switch.py`
    app.add_middleware(GZipMiddleware, minimum_size=1024)
    app.add_middleware(
        CORSMiddleware,
        allow_origins=settings.cors_origins,
        allow_methods=["*"],
        allow_headers=["*"],
    )
    # Optional auth (auth.py): password, OIDC and/or trusted proxy header. Off unless one
    # of them is configured. The middleware always runs: it names the request's user (the
    # owner user in open mode).
    authenticator: Authenticator | None = None
    if settings.auth_methods:
        app.state.auth_secret = session_secret(settings)
        authenticator = Authenticator(settings, app.state.auth_secret)
        app.state.authenticator = authenticator
        app.state.login_limiter = LoginLimiter()
        # (client IP, username) failures: a sign-in attempt never locks a name for others.
        app.state.pair_limiter = LoginLimiter()
        # Per signed-in user (password change): nobody else can burn it.
        app.state.user_limiter = LoginLimiter(USERNAME_MAX_FAILURES)
        if not settings.alerts_internal_token:
            logging.getLogger("tickerglass.auth").warning(
                "auth is enabled but ALERTS_INTERNAL_TOKEN is not set: the alerts service "
                "cannot authenticate (its requests are refused with 401/403) and alerts will "
                "not fire; set the same ALERTS_INTERNAL_TOKEN for the api and alerts containers"
            )
        if "oidc" in settings.auth_methods:
            app.state.oidc = OidcClient(settings)
        if {"oidc", "header"} & set(settings.auth_methods) and settings.auth_allow_any_user:
            logging.getLogger("tickerglass.auth").warning(
                "AUTH_ALLOW_ANY_USER=true: every account your identity provider accepts can sign in"
            )
    # `/api/mcp` takes bearer tokens only (mcp/gate.py), and is a 404 while MCP is off.
    mcp_gate = McpGate(
        settings,
        auth_enabled=authenticator is not None,
        failures=LoginLimiter(),
        trusted=parse_networks(settings.trusted_proxies),
    )
    app.add_middleware(
        AuthMiddleware,
        authenticator=authenticator,
        internal_token=settings.alerts_internal_token,
        mcp=mcp_gate,
        mcp_on=lambda: app.state.mcp is not None,
    )
    # Opt-in Prometheus metrics (docs/design/metrics.md). Outermost, so it also counts what
    # the guards above refuse. The collector reads `app.state` lazily, at scrape time.
    app.state.metrics = None
    if settings.metrics_enabled:
        app.state.metrics = Metrics(app)
        app.add_middleware(MetricsMiddleware, metrics=app.state.metrics)
    # The built web app (static_web.py), opt-in: outside auth (the page is public) and metrics,
    # and it never takes the API's own paths.
    if settings.web_dist_dir:
        add_static_web(app, settings.web_dist_dir, desktop=settings.desktop_mode)
    # Desktop mode (desktop_guard.py): added last, so the true outermost layer: a request that
    # fails the Host/token check is refused before anything else (CORS, auth, metrics) sees it.
    if settings.desktop_mode:
        assert settings.desktop_token is not None  # settings validation guarantees it
        app.add_middleware(DesktopGuard, token=settings.desktop_token, port=settings.api_port)

    @app.exception_handler(RequestValidationError)
    async def _invalid(request: Request, exc: RequestValidationError) -> JSONResponse:
        errors = exc.errors()
        if any(
            p in request.url.path for p in ("/brokers", "/alerts/channels", "/orderflow/sources")
        ):
            # The rejected input may be a credential (a mistyped field name): never echo.
            errors = [{k: v for k, v in e.items() if k not in ("input", "ctx")} for e in errors]
        return JSONResponse({"detail": _finite(jsonable_encoder(errors))}, status_code=422)

    @app.exception_handler(SymbolNotFound)
    async def _not_found(_: Request, exc: SymbolNotFound) -> JSONResponse:
        return JSONResponse({"detail": f"symbol not found: {exc}"}, status_code=404)

    @app.exception_handler(RateLimited)
    async def _rate_limited(_: Request, exc: RateLimited) -> JSONResponse:
        return JSONResponse(
            {"detail": str(exc)},
            status_code=429,
            headers={"Retry-After": str(exc.retry_after)},
        )

    @app.exception_handler(ProviderUnsupported)
    async def _unsupported(request: Request, exc: ProviderUnsupported) -> JSONResponse:
        spec: ProviderSpec | None = getattr(request.app.state, "provider_spec", None)
        name = exc.provider or (spec.id if spec else None)
        return JSONResponse(
            {
                "detail": str(ProviderUnsupported(exc.feature, name)),
                "code": "unsupported",
                "feature": exc.feature,
                "provider": name,
            },
            status_code=501,
        )

    @app.exception_handler(AreaNotSelected)
    async def _area_off(_: Request, exc: AreaNotSelected) -> JSONResponse:
        return JSONResponse(
            {"detail": str(exc), "code": "area_not_selected", "area": exc.area}, status_code=409
        )

    @app.exception_handler(CacheRetired)
    async def _cache_retired(_: Request, __: CacheRetired) -> JSONResponse:
        # The data source was switched while this request was running; a retry runs on it.
        return JSONResponse(
            {"detail": "data source changed; retry", "code": "provider_switched"},
            status_code=503,
            headers={"Retry-After": "1"},
        )

    @app.exception_handler(ProviderNotConfigured)
    async def _not_configured(_: Request, exc: ProviderNotConfigured) -> JSONResponse:
        return JSONResponse({"detail": str(exc), "code": "not_configured"}, status_code=503)

    @app.exception_handler(UpstreamUnavailable)
    async def _unavailable(_: Request, exc: UpstreamUnavailable) -> JSONResponse:
        return JSONResponse({"detail": str(exc)}, status_code=503)

    @app.exception_handler(ProviderError)
    async def _upstream(_: Request, exc: ProviderError) -> JSONResponse:
        return JSONResponse({"detail": str(exc)}, status_code=502)

    api = APIRouter(prefix="/api")

    @api.get("/health")
    def health() -> dict[str, str]:
        return {"status": "ok", "version": __version__}

    api.include_router(health_routes.router)
    api.include_router(bars.router)
    api.include_router(cache.router)
    api.include_router(symbols.router)
    api.include_router(market.router)
    api.include_router(local.router)
    api.include_router(breadth.router)
    api.include_router(statistics.router)
    api.include_router(sec.router)
    api.include_router(providers.router)
    api.include_router(layouts.router)
    api.include_router(drawings.router)
    api.include_router(templates.router)
    api.include_router(user_settings.router)
    api.include_router(notes.router)
    api.include_router(user_scripts.router)
    api.include_router(watchlists.router)
    api.include_router(watchlists.flags_router)
    api.include_router(screener.router)
    api.include_router(hotlists.router)
    api.include_router(calendar.router)
    api.include_router(peers.router)
    api.include_router(screens.router)
    api.include_router(screener_scripts.router)
    api.include_router(alerts.router)
    api.include_router(digest.router)
    api.include_router(filing_alerts.router)
    api.include_router(portfolio.router)
    api.include_router(brokers.router)
    api.include_router(ai_conversations.router)
    api.include_router(ai.router)
    api.include_router(auth.router)
    api.include_router(users.router)
    api.include_router(users.me_router)
    api.include_router(mcp_tokens.router)
    api.include_router(server.router)
    api.include_router(backups.router)
    api.include_router(transfer.router)
    api.include_router(orderflow.router)
    api.include_router(orderflow_sources.router)
    app.include_router(api)
    app.include_router(live.router)
    app.include_router(orderflow.ws_router)
    # An ASGI route (not a Mount): exactly `/api/mcp`, no redirect on the bare path.
    app.router.routes.append(Route("/api/mcp", LazyEndpoint(), include_in_schema=False))
    if settings.metrics_enabled:
        app.include_router(metrics_routes.router)
    return app


app = create_app()
