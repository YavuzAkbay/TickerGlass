"""Market data providers the API can run on, chosen by the `MARKET_PROVIDER` setting.

Adding a provider: implement `MarketDataProvider` (and optionally a `LiveSource`) in a
module next to this one, add a `ProviderSpec` to `PROVIDERS`. A provider with settings of
its own declares them as a `BaseSettings` model (`config`, env prefix `<ID>_`). See
docs/providers.md.
"""

import types
from collections.abc import Callable, Mapping
from dataclasses import dataclass
from datetime import datetime
from typing import Any, Literal, Union, get_args, get_origin

import pandas as pd
from pydantic import SecretStr, ValidationError
from pydantic_settings import BaseSettings, DotEnvSettingsSource, EnvSettingsSource

from ..live import LiveSource
from ..settings import Settings
from . import crypto, massive, tiingo
from .alpaca import AlpacaConfig, AlpacaLiveSource, AlpacaProvider
from .alpaca import capabilities_for as alpaca_capabilities
from .alpaca import costs_for as alpaca_costs
from .alpaca import effective_feed as alpaca_feed
from .alpaca import plan_of as alpaca_plan
from .alpaca import setting_defaults_for as alpaca_defaults
from .base import (
    Budget,
    Capabilities,
    ConfigField,
    CostModel,
    MarketDataProvider,
    ProviderNotConfigured,
)
from .http import overridden_host
from .stooq import BASE_URL as STOOQ_BASE_URL
from .stooq import StooqConfig, StooqProvider
from .stooq import capabilities as stooq_capabilities
from .stooq import costs as stooq_costs
from .stooq import setting_defaults as stooq_setting_defaults

# Light module (HTTP over the standard library, pandas is loaded anyway): imported eagerly.
from .twelvedata import (
    TwelveDataConfig,
    TwelveDataProvider,
    capabilities_for,
    costs_for,
    effective_profile,
    setting_defaults_for,
)


def _full_capabilities(_: BaseSettings | None) -> Capabilities:
    return Capabilities.full()


def _default_costs(_: BaseSettings | None) -> CostModel:
    return CostModel()


def _no_defaults(_: BaseSettings | None) -> Mapping[str, Any]:
    return {}


def _no_plan(_: BaseSettings | None) -> str | None:
    return None


def _no_identity(_: BaseSettings | None) -> str | None:
    return None


def _host_identity(default_url: str) -> Callable[[BaseSettings | None], str | None]:
    """A cache identity for a provider whose only variant is the host of its `base_url`: none
    on the default host, so existing caches keep their marker."""

    def identity(config: BaseSettings | None) -> str | None:
        url = getattr(config, "base_url", None)
        return overridden_host(url, default_url) if isinstance(url, str) else None

    return identity


def _alpaca_identity(config: BaseSettings | None) -> str | None:
    # IEX and SIP volumes differ: bars of one are not the other's.
    return alpaca_feed(config) if isinstance(config, AlpacaConfig) else None


@dataclass(frozen=True)
class ProviderSpec:
    """A provider and everything the app needs to run it without importing it. The
    callables receive the provider's config (None when it has no config model, or when
    required settings are missing: `capabilities` and `costs` must cope with that)."""

    id: str
    name: str
    description: str
    #: Needs internet access to an upstream service.
    network: bool
    #: Usage terms the user should know about, shown in the app.
    terms: str | None
    #: A symbol the connection test asks for.
    probe_symbol: str
    make: Callable[[Settings, BaseSettings | None], MarketDataProvider]
    #: Streaming source for live ticks (the hub polls quotes while it is quiet); None, or
    #: a None result, means polling only.
    make_live: Callable[[MarketDataProvider, BaseSettings | None], LiveSource | None] | None = None
    #: The provider's own settings: env prefix `<ID>_`, secrets as `SecretStr`.
    config: type[BaseSettings] | None = None
    capabilities: Callable[[BaseSettings | None], Capabilities] = _full_capabilities
    costs: Callable[[BaseSettings | None], CostModel] = _default_costs
    #: Defaults for global `Settings` fields (request budget, TTLs, poll intervals) that
    #: suit this provider; applied only to fields the user did not set.
    setting_defaults: Callable[[BaseSettings | None], Mapping[str, Any]] = _no_defaults
    #: Name of the subscription plan the budget follows, if the provider has plans.
    plan: Callable[[BaseSettings | None], str | None] = _no_plan
    #: `history` pages through long ranges itself (one call per backfill window): the bar
    #: service then does not split them in Yahoo-sized chunks.
    self_paging: bool = False
    #: What, besides the provider, decides the data it serves (the exchange of a crypto
    #: provider, a data feed): bars cached under one identity are not another's. None (also
    #: when the config is missing) means the provider alone; see `cache_source`.
    cache_identity: Callable[[BaseSettings | None], str | None] = _no_identity


def cache_source(spec: ProviderSpec, config: BaseSettings | None) -> str:
    """The marker the market data cache is filled under (`services.cache_source`): the provider
    id, or `<id>:<identity>` when `spec.cache_identity` names one. A provider without an
    identity keeps its plain id, so caches written before identities existed stay valid."""
    identity = spec.cache_identity(config)
    return spec.id if identity is None else f"{spec.id}:{identity}"


def env_cache_source(spec: ProviderSpec) -> str | None:
    """`cache_source` under the config the environment holds now. None when that config is
    missing or invalid: nothing is fetched then (the stack reports why), and the cache keeps
    its marker, so a key removed for a while does not cost a wipe and a full re-backfill."""
    try:
        config = load_config(spec)
    except (ProviderNotConfigured, ValidationError):
        return None
    return cache_source(spec, config)


class UnconfiguredProvider:
    """Stands in for a provider whose required settings are missing: the app starts and
    every call fails with `ProviderNotConfigured` naming what to set."""

    def __init__(self, message: str) -> None:
        self._message = message

    def _fail(self) -> ProviderNotConfigured:
        return ProviderNotConfigured(self._message)

    def history(
        self,
        symbol: str,
        interval: str,
        start: datetime | None,
        end: datetime | None,
        prepost: bool,
    ) -> pd.DataFrame:
        raise self._fail()

    def symbol_info(self, symbol: str) -> dict[str, Any]:
        raise self._fail()

    def search(self, query: str, limit: int) -> list[dict[str, Any]]:
        raise self._fail()

    def quotes(self, symbols: list[str]) -> list[dict[str, Any]]:
        raise self._fail()

    def extended_quotes(self, symbols: list[str]) -> list[dict[str, Any]]:
        raise self._fail()

    def events(self, symbol: str) -> dict[str, Any]:
        raise self._fail()

    def options(self, symbol: str, expiry: str | None) -> dict[str, Any]:
        raise self._fail()

    def news(self, symbol: str, limit: int) -> list[dict[str, Any]]:
        raise self._fail()

    def fundamentals(self, symbol: str) -> dict[str, Any]:
        raise self._fail()


def _env_prefix(model: type[BaseSettings]) -> str:
    return str(model.model_config.get("env_prefix") or "")


#: Config values the user entered in the app, by provider id then config field name. Filled
#: at start-up and on every save (`services.provider_config`), so the synchronous
#: `load_config` never touches the database.
_STORED: dict[str, dict[str, str]] = {}


def set_stored_config(provider_id: str, values: Mapping[str, str]) -> None:
    """Replace the app-entered config of one provider (empty: none)."""
    if values:
        _STORED[provider_id] = dict(values)
    else:
        _STORED.pop(provider_id, None)


def replace_stored_configs(all_values: Mapping[str, Mapping[str, str]]) -> None:
    """Replace the app-entered config of every provider."""
    _STORED.clear()
    for provider_id, values in all_values.items():
        set_stored_config(provider_id, values)


def stored_config(provider_id: str) -> dict[str, str]:
    return dict(_STORED.get(provider_id, {}))


def env_provided(model: type[BaseSettings]) -> set[str]:
    """Names of the fields the environment (or the model's `.env` file) sets."""
    keys: set[str] = set(EnvSettingsSource(model)())
    keys |= set(DotEnvSettingsSource(model)())
    return keys


def construct_config(
    model: type[BaseSettings], stored: Mapping[str, str], *, env: bool = True
) -> BaseSettings:
    """The config of `model`: environment first, `stored` (app-entered) values for the
    fields the environment does not set. Init values normally beat the environment in
    pydantic-settings, hence stored values of env-provided fields are left out."""
    known = model.model_fields.keys()
    taken = env_provided(model) if env else set()
    kwargs: dict[str, Any] = {k: v for k, v in stored.items() if k in known and k not in taken}
    return model(**kwargs)


def load_config(spec: ProviderSpec) -> BaseSettings | None:
    """The provider's config from the environment, completed by the values entered in the
    app (None without a config model).

    Raises `ProviderNotConfigured` naming the settings when required ones are missing, and
    pydantic's `ValidationError` for invalid values."""
    if spec.config is None:
        return None
    try:
        return construct_config(spec.config, _STORED.get(spec.id, {}))
    except ValidationError as exc:
        missing = [str(e["loc"][0]) for e in exc.errors() if e["type"] == "missing" and e["loc"]]
        if len(missing) != len(exc.errors()):
            raise
        prefix = _env_prefix(spec.config)
        names = ", ".join(f"{prefix}{name}".upper() for name in missing)
        raise ProviderNotConfigured(
            f"{names} {'is' if len(missing) == 1 else 'are'} not set"
        ) from exc


def is_configured(spec: ProviderSpec) -> bool:
    """The provider can run: it has no config model, or the environment and the app's
    stored values hold a valid one (required settings set)."""
    try:
        load_config(spec)
    except (ProviderNotConfigured, ValidationError):
        return False
    return True


def missing_config(spec: ProviderSpec) -> list[str]:
    """Names of the provider's required settings that are not set (empty when it is
    configured or its config is invalid for another reason)."""
    if spec.config is None:
        return []
    try:
        construct_config(spec.config, _STORED.get(spec.id, {}))
    except ValidationError as exc:
        prefix = _env_prefix(spec.config)
        return [
            f"{prefix}{e['loc'][0]}".upper()
            for e in exc.errors()
            if e["type"] == "missing" and e["loc"]
        ]
    return []


def _is_secret(annotation: Any) -> bool:
    if annotation is SecretStr:
        return True
    if get_origin(annotation) in (Union, types.UnionType):
        return any(_is_secret(a) for a in get_args(annotation))
    return False


def config_fields(spec: ProviderSpec, config: BaseSettings | None) -> list[ConfigField]:
    """The provider's settings for display: which are set (and from where), and the values
    of non-secret ones (secrets never carry a value). `config` None shows everything as unset."""
    if spec.config is None:
        return []
    prefix = _env_prefix(spec.config)
    from_env = env_provided(spec.config)
    stored = _STORED.get(spec.id, {})
    out: list[ConfigField] = []
    for name, field in spec.config.model_fields.items():
        secret = _is_secret(field.annotation)
        source: Literal["env", "app"] | None = (
            "env" if name in from_env else "app" if name in stored else None
        )
        is_set = source is not None or (config is not None and name in config.model_fields_set)
        value: Any = None
        if not secret:
            if config is not None:
                value = getattr(config, name)
            elif not field.is_required():
                value = field.get_default(call_default_factory=True)
        out.append(
            ConfigField(
                name=name,
                env=f"{prefix}{name}".upper(),
                label=field.title or name.replace("_", " ").capitalize(),
                secret=secret,
                required=field.is_required(),
                set=is_set,
                value=value,
                source=source,
            )
        )
    return out


def apply_setting_defaults(
    spec: ProviderSpec, settings: Settings, config: BaseSettings | None
) -> Settings:
    """`settings` with the provider's `setting_defaults` for every field the user did not
    set (env, `.env` or constructor): what is set always wins."""
    updates = dict(spec.setting_defaults(config))
    unknown = updates.keys() - Settings.model_fields.keys()
    if unknown:
        raise ValueError(f"{spec.id}: setting_defaults names unknown settings {sorted(unknown)}")
    updates = {k: v for k, v in updates.items() if k not in settings.model_fields_set}
    return settings.model_copy(update=updates) if updates else settings


def budget_of(settings: Settings) -> Budget:
    """The request budget the guard runs with under `settings`."""
    return Budget(
        rate_per_min=settings.upstream_rate_per_min,
        burst=settings.upstream_burst,
        daily=settings.upstream_daily_limit or None,
    )


def _yahoo(settings: Settings, _: BaseSettings | None) -> MarketDataProvider:
    from .yahoo import YahooProvider

    return YahooProvider(
        retries=settings.upstream_retries,
        rate_limit_retries=settings.upstream_rate_limit_retries,
        quote_v7_retry_s=settings.quote_v7_retry_s,
    )


def _yahoo_live(_: MarketDataProvider, __: BaseSettings | None) -> LiveSource | None:
    from .yahoo_live import YahooLiveSource

    return YahooLiveSource()


def _demo(_: Settings, __: BaseSettings | None) -> MarketDataProvider:
    from .demo import DemoProvider

    return DemoProvider()


def _demo_live(provider: MarketDataProvider, _: BaseSettings | None) -> LiveSource | None:
    from .demo import DemoLiveSource, DemoProvider

    assert isinstance(provider, DemoProvider)
    return DemoLiveSource(provider)


def _twelvedata(settings: Settings, config: BaseSettings | None) -> MarketDataProvider:
    assert isinstance(config, TwelveDataConfig)
    # A deep history call may page as far as the per-minute burst pays for (one credit each),
    # keeping one credit of it for the user's other requests.
    return TwelveDataProvider(config, max_pages=max(1, settings.upstream_burst - 1))


def _twelvedata_capabilities(config: BaseSettings | None) -> Capabilities:
    return capabilities_for(effective_profile(config))


def _twelvedata_costs(config: BaseSettings | None) -> CostModel:
    return costs_for(effective_profile(config))


def _twelvedata_defaults(config: BaseSettings | None) -> Mapping[str, Any]:
    return setting_defaults_for(effective_profile(config))


def _twelvedata_plan(config: BaseSettings | None) -> str | None:
    return config.plan if isinstance(config, TwelveDataConfig) else "basic"


def _stooq(_: Settings, config: BaseSettings | None) -> MarketDataProvider:
    assert isinstance(config, StooqConfig)
    return StooqProvider(config)


def _alpaca(settings: Settings, config: BaseSettings | None) -> MarketDataProvider:
    assert isinstance(config, AlpacaConfig)
    # A deep history call may page as far as the burst pays for, keeping one request of it.
    return AlpacaProvider(config, max_pages=max(1, settings.upstream_burst - 1))


def _alpaca_live(_: MarketDataProvider, config: BaseSettings | None) -> LiveSource | None:
    assert isinstance(config, AlpacaConfig)
    return AlpacaLiveSource(config)


PROVIDERS: dict[str, ProviderSpec] = {
    "yahoo": ProviderSpec(
        id="yahoo",
        name="Yahoo Finance",
        description="Stocks, ETFs, indices, FX and crypto through yfinance. Free, unofficial API.",
        network=True,
        terms="Yahoo's terms allow personal use only: do not run a public instance on it.",
        probe_symbol="SPY",
        make=_yahoo,
        make_live=_yahoo_live,
    ),
    "demo": ProviderSpec(
        id="demo",
        name="Demo data",
        description="Generated prices for any symbol, offline. For trying the app and tests.",
        network=False,
        terms=None,
        probe_symbol="GLSS",
        make=_demo,
        make_live=_demo_live,
    ),
    "twelvedata": ProviderSpec(
        id="twelvedata",
        name="Twelve Data",
        description=(
            "US stocks, ETFs, forex and crypto from the Twelve Data API (non-US exchanges "
            "from the Grow plan). Needs an API key; credits are metered per plan."
        ),
        network=True,
        terms=(
            "Needs a Twelve Data API key (TWELVEDATA_API_KEY) and follows your plan's credits "
            "(Basic: 8 per minute, 800 per day). Check the plan's terms before sharing data."
        ),
        probe_symbol="AAPL",
        make=_twelvedata,
        config=TwelveDataConfig,
        capabilities=_twelvedata_capabilities,
        costs=_twelvedata_costs,
        setting_defaults=_twelvedata_defaults,
        plan=_twelvedata_plan,
        self_paging=True,
    ),
    "massive": ProviderSpec(
        id="massive",
        name="Massive (formerly Polygon.io)",
        description=(
            "US stocks and ETFs (plus crypto and forex where the key allows) from the Massive "
            "API, formerly Polygon.io. Needs an API key; the free plan is end-of-day only."
        ),
        network=True,
        terms=(
            "Needs a Massive API key (MASSIVE_API_KEY) and follows your plan (Basic: end-of-day "
            "data, 2 years, 5 calls per minute; paid plans: minute bars, 15-minute delayed on "
            "Starter and Developer). Check the plan's terms before sharing data."
        ),
        probe_symbol="AAPL",
        make=massive.make_provider,
        config=massive.MassiveConfig,
        capabilities=massive.spec_capabilities,
        costs=massive.spec_costs,
        setting_defaults=massive.spec_setting_defaults,
        plan=massive.spec_plan,
        self_paging=True,
        cache_identity=_host_identity(massive.BASE_URL),
    ),
    "alpaca": ProviderSpec(
        id="alpaca",
        name="Alpaca",
        description=(
            "US stocks, ETFs and crypto from Alpaca Market Data with live trade updates. "
            "Needs a free API key pair; the free plan serves the IEX feed."
        ),
        network=True,
        terms=(
            "Needs Alpaca API keys (ALPACA_KEY_ID, ALPACA_SECRET_KEY). Free plan: IEX prices "
            "only (not the full consolidated tape), 200 requests per minute, live updates "
            "for 30 symbols at a time (the rest are polled). Check Alpaca's data terms "
            "before sharing data."
        ),
        probe_symbol="AAPL",
        make=_alpaca,
        make_live=_alpaca_live,
        config=AlpacaConfig,
        capabilities=alpaca_capabilities,
        costs=alpaca_costs,
        setting_defaults=alpaca_defaults,
        plan=alpaca_plan,
        self_paging=True,
        cache_identity=_alpaca_identity,
    ),
    "tiingo": ProviderSpec(
        id="tiingo",
        name="Tiingo",
        description=(
            "US stocks and ETFs (end-of-day history, IEX intraday bars and quotes) and crypto "
            "from the Tiingo API. Needs an API key; the free plan allows 50 requests per hour."
        ),
        network=True,
        terms=(
            "Needs a Tiingo API key (TIINGO_API_KEY). Free plan: 50 requests per hour, 1000 per "
            "day and 500 unique symbols per month; prices are IEX-based, with 5-minute and "
            "longer bars. Live updates are opt-in (TIINGO_STREAM). Check Tiingo's terms "
            "before sharing data."
        ),
        probe_symbol="AAPL",
        make=tiingo.make_provider,
        make_live=tiingo.make_live,
        config=tiingo.TiingoConfig,
        capabilities=tiingo.spec_capabilities,
        costs=tiingo.spec_costs,
        setting_defaults=tiingo.spec_setting_defaults,
        plan=tiingo.spec_plan,
        self_paging=True,
        cache_identity=_host_identity(tiingo.BASE_URL),
    ),
    "stooq": ProviderSpec(
        id="stooq",
        name="Stooq",
        description=(
            "Daily, weekly and monthly history for US, UK, German and Japanese stocks, "
            "indices, FX and crypto from stooq.com. Free, needs a manually obtained key."
        ),
        network=True,
        terms=(
            "Unofficial, personal use, may break without notice. Needs a key from "
            "https://stooq.com/q/d/?s=aapl.us&get_apikey (STOOQ_API_KEY); daily bars only, "
            "no search, events or fundamentals."
        ),
        probe_symbol="AAPL",
        make=_stooq,
        config=StooqConfig,
        capabilities=lambda _: stooq_capabilities(),
        costs=lambda _: stooq_costs(),
        setting_defaults=lambda _: stooq_setting_defaults(),
        cache_identity=_host_identity(STOOQ_BASE_URL),
    ),
    "crypto": ProviderSpec(
        id="crypto",
        name="Crypto exchange",
        description=(
            "Crypto spot pairs straight from Kraken, Coinbase or Binance (CRYPTO_EXCHANGE) with "
            "live ticks. Public data, no API key."
        ),
        network=True,
        terms=(
            "Reads the public market data of one exchange (CRYPTO_EXCHANGE: kraken, coinbase or "
            "binance; default kraken), no account or key. Crypto pairs only (BTC-USD, ETH-USDT); "
            "quotes cover a rolling 24 hours, Kraken keeps only its latest 720 bars per "
            "interval. Check the exchange's API terms before sharing data."
        ),
        probe_symbol="BTC-USD",
        make=crypto.make_provider,
        make_live=crypto.make_live,
        config=crypto.CryptoConfig,
        capabilities=crypto.capabilities_for,
        costs=crypto.costs_for,
        setting_defaults=crypto.setting_defaults_for,
        plan=crypto.plan_of,
        self_paging=True,
        cache_identity=crypto.cache_identity,
    ),
}
