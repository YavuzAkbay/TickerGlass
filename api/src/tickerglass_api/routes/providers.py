"""The market data provider this API runs on, and a connection test (first-run setup)."""

import asyncio
import time
from typing import TYPE_CHECKING, Any

from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import JSONResponse
from pydantic import BaseModel, ValidationError
from pydantic_settings import BaseSettings

from ..deps import AdminDep
from ..providers.base import ProviderError, ProviderNotConfigured, as_metered
from ..providers.registry import (
    PROVIDERS,
    ProviderSpec,
    apply_setting_defaults,
    budget_of,
    config_fields,
    construct_config,
    load_config,
    stored_config,
)
from ..services.provider_config import save_provider_config
from ..settings import Settings
from ..stack import SwitchRefused

if TYPE_CHECKING:
    from ..app import ProviderRuntime

router = APIRouter(prefix="/providers", tags=["providers"])


def _config_of(spec: ProviderSpec, runtime: "ProviderRuntime") -> BaseSettings | None:
    """Config of `spec`; the active provider's is already loaded. A provider that is not
    running never fails the listing: missing or invalid settings read as unset."""
    if runtime.spec is not None and runtime.spec.id == spec.id:
        config: BaseSettings | None = runtime.config
        return config
    try:
        return load_config(spec)
    except (ProviderNotConfigured, ValidationError):
        return None


def _describe(spec: ProviderSpec, runtime: "ProviderRuntime") -> dict[str, Any]:
    """What the app shows of a provider. Config values of secrets are never included."""
    config = _config_of(spec, runtime)
    settings: Settings = apply_setting_defaults(spec, runtime.user_settings, config)
    budget = budget_of(settings)
    return {
        "id": spec.id,
        "name": spec.name,
        "description": spec.description,
        "network": spec.network,
        "terms": spec.terms,
        "configured": spec.config is None or config is not None,
        "capabilities": spec.capabilities(config).to_json(),
        "costs": spec.costs(config).to_json(),
        "budget": {
            "ratePerMin": budget.rate_per_min,
            "burst": budget.burst,
            "daily": budget.daily,
        },
        "config": [f.to_json() for f in config_fields(spec, config)],
        "plan": spec.plan(config),
    }


def providers_payload(app_state: Any) -> dict[str, Any]:
    """Every provider this build knows; `active` is the one in use (None for a custom one).
    `switchable`: the app may switch providers; `selectedBy`: who chose the active one."""
    runtime: ProviderRuntime = app_state.runtime
    spec: ProviderSpec | None = runtime.spec
    settings: Settings = runtime.settings
    snap = runtime.guard.snapshot()
    calibrated: bool = snap["calibrated"]
    # What the guard runs with now: after calibration that is what the upstream reported.
    daily = snap["daily"]["limit"] if snap["daily"] else None
    return {
        "active": spec.id if spec else None,
        "setting": "MARKET_PROVIDER",
        "switchable": app_state.switcher.switching_enabled and spec is not None,
        "selectedBy": app_state.market_stack.selected_by,
        "providers": [_describe(p, runtime) for p in PROVIDERS.values()],
        "activeCapabilities": runtime.capabilities.to_json(),
        "effectiveLimits": {
            "creditsPerMin": snap["ratePerMin"] if calibrated else runtime.budget.rate_per_min,
            "dailyCredits": daily if calibrated else runtime.budget.daily,
            "quoteTtlS": settings.quote_ttl_s,
            "pollIntervalS": settings.live_poll_interval_s,
            "source": "calibrated" if calibrated else runtime.limits_source,
        },
    }


@router.get("")
def providers(request: Request) -> dict[str, Any]:
    return providers_payload(request.app.state)


class ActiveProvider(BaseModel):
    id: str


@router.post("/active", response_model=None)
async def set_active(
    _: AdminDep, body: ActiveProvider, request: Request
) -> dict[str, Any] | JSONResponse:
    """Switch the app to another provider (clears the market data cache); answers like
    `GET /providers`. A refused switch answers `{detail, code, ...}` with its status."""
    try:
        await request.app.state.switcher.switch(body.id)
    except SwitchRefused as exc:
        return JSONResponse(
            {"detail": exc.detail, "code": exc.code, **exc.extra},
            status_code=exc.status,
            headers=exc.headers,
        )
    return providers_payload(request.app.state)


class ProviderConfigBody(BaseModel):
    #: Config field name -> new value; null or "" clears the stored value.
    values: dict[str, str | None]


@router.put("/{provider_id}/config", response_model=None)
async def set_config(
    _: AdminDep, provider_id: str, body: ProviderConfigBody, request: Request
) -> dict[str, Any] | JSONResponse:
    """Store settings (API keys) entered in the app and apply them now: the active provider
    is rebuilt on them. The environment still wins over a stored value. Answers like
    `GET /providers`."""
    spec = PROVIDERS.get(provider_id)
    if spec is None:
        raise HTTPException(404, f"unknown provider {provider_id!r}")
    known = spec.config.model_fields.keys() if spec.config is not None else set()
    unknown = sorted(body.values.keys() - known)
    if unknown:
        raise HTTPException(400, f"unknown setting {', '.join(unknown)} for {spec.name}")
    assert spec.config is not None or not body.values
    merged = stored_config(provider_id)
    for name, value in body.values.items():
        if value is None or not value.strip():
            merged.pop(name, None)
        else:
            merged[name] = value.strip()
    if spec.config is not None:
        try:
            construct_config(spec.config, merged)
        except ValidationError as exc:
            # Required settings still missing is fine (saved partially); anything else is not.
            # Only the field and the message are reported, never the value.
            bad = [e for e in exc.errors() if e["type"] != "missing"]
            if bad:
                detail = "; ".join(f"{'.'.join(str(p) for p in e['loc'])}: {e['msg']}" for e in bad)
                raise HTTPException(422, f"invalid settings: {detail}") from None
    engine = request.app.state.engine
    await asyncio.to_thread(save_provider_config, engine, provider_id, merged)
    runtime: ProviderRuntime = request.app.state.runtime
    if runtime.spec is not None and runtime.spec.id == provider_id:
        try:
            await request.app.state.switcher.reload_active()
        except SwitchRefused as exc:
            return JSONResponse(
                {"detail": exc.detail, "code": exc.code, **exc.extra},
                status_code=exc.status,
                headers=exc.headers,
            )
    return providers_payload(request.app.state)


@router.get("/usage")
def usage(request: Request) -> dict[str, Any]:
    """Credits left in the guard's budget, for the budget bar and the "exhausted" notice.
    Read from the guard's own accounting: never an upstream request (and no credits)."""
    runtime: ProviderRuntime = request.app.state.runtime
    spec: ProviderSpec | None = runtime.spec
    snap = runtime.guard.snapshot()
    daily = snap["daily"]
    return {
        "plan": spec.plan(runtime.config) if spec else None,
        # Only a provider with credits to run out of is polled for its usage.
        "metered": (
            daily is not None
            or runtime.limits_source == "plan"
            or snap["calibrated"]
            or as_metered(runtime.provider.inner) is not None
        ),
        "minute": {"limit": round(snap["ratePerMin"]), "left": max(0, int(snap["tokens"]))},
        "daily": (
            {"limit": daily["limit"], "used": daily["used"], "resetAt": daily["resetAt"]}
            if daily
            else None
        ),
        "state": snap["state"],
        "retryAfterS": snap["retryAfterS"],
    }


@router.post("/test")
def test_connection(_: AdminDep, request: Request) -> dict[str, Any]:
    """Ask the active provider for one quote, through the upstream guard (counts as one request)."""
    spec: ProviderSpec | None = request.app.state.provider_spec
    symbol = spec.probe_symbol if spec else "SPY"
    started = time.perf_counter()
    try:
        rows = request.app.state.provider.quotes([symbol])
    except ProviderNotConfigured as exc:
        return {"ok": False, "symbol": symbol, "error": str(exc), "code": "not_configured"}
    except ProviderError as exc:
        return {"ok": False, "symbol": symbol, "error": str(exc) or type(exc).__name__}
    latency = round((time.perf_counter() - started) * 1000)
    row = next((r for r in rows if r.get("symbol") == symbol), None)
    if row is None or row.get("last") is None:
        return {"ok": False, "symbol": symbol, "error": f"No quote for {symbol}"}
    return {"ok": True, "symbol": symbol, "price": row["last"], "latencyMs": latency}
