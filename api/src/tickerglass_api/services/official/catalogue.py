"""Which official series exist and where they are published. Holds no observation values: those
only ever come from the agency, at the user's request.

A source may be added only after its terms of use were read and recorded here (`terms_checked`)
and in docs/design/official-statistics.md section 2.
"""

from dataclasses import dataclass, replace
from functools import cached_property
from typing import Any, Literal

from ...statsns import parse_stats, stats_symbol


@dataclass(frozen=True)
class Source:
    id: str
    #: Shown wherever a series is: plain text, never a logo.
    name: str
    url: str
    licence: str
    licence_url: str
    #: The day (ISO) someone last read the terms of use.
    terms_checked: str
    #: Requests a day this installation allows itself.
    daily_cap: int
    rate_per_min: float
    burst: int
    host: str
    #: What one request can hold: the same series of several areas, any series of the agency,
    #: or a single series.
    batch: Literal["kind", "source", "one"] = "one"
    #: The first download takes every series of the agency, because its daily limit is too low
    #: to ask for them one by one.
    whole: bool = False
    timeout_s: float = 20.0
    #: The notice the licence asks for; `{title}` and `{date}` are the product and its
    #: period, `{fetched}` the day of the download.
    statement: str = ""


EUROSTAT = Source(
    id="eurostat",
    name="Eurostat",
    url="https://ec.europa.eu/eurostat",
    licence="Free reuse with acknowledgement of the source",
    licence_url="https://ec.europa.eu/eurostat/help/copyright-notice",
    terms_checked="2026-12-24",
    daily_cap=200,
    rate_per_min=10,
    burst=5,
    host="ec.europa.eu",
    batch="kind",
)
STATCAN = Source(
    id="statcan",
    name="Statistics Canada",
    url="https://www.statcan.gc.ca/en/start",
    licence="Statistics Canada Open Licence",
    licence_url="https://www.statcan.gc.ca/en/terms-conditions/open-licence",
    terms_checked="2026-12-24",
    daily_cap=200,
    rate_per_min=10,
    burst=5,
    host="www150.statcan.gc.ca",
    batch="source",
    statement=(
        "Adapted from Statistics Canada, {title}, {date}. This does not constitute an "
        "endorsement by Statistics Canada of this product."
    ),
)
ONS = Source(
    id="ons",
    name="Office for National Statistics",
    url="https://www.ons.gov.uk",
    licence="Open Government Licence v3.0",
    licence_url="https://www.nationalarchives.gov.uk/doc/open-government-licence/version/3/",
    terms_checked="2026-12-24",
    daily_cap=200,
    rate_per_min=10,
    burst=5,
    host="www.ons.gov.uk",
    statement=(
        "Contains public sector information licensed under the Open Government Licence v3.0."
    ),
)
ECB = Source(
    id="ecb",
    name="European Central Bank",
    url="https://data.ecb.europa.eu",
    licence="Free reuse with acknowledgement of the source",
    licence_url="https://www.ecb.europa.eu/services/using-our-site/disclaimer/html/index.en.html",
    terms_checked="2026-12-24",
    daily_cap=100,
    rate_per_min=10,
    burst=5,
    host="data-api.ecb.europa.eu",
    # Its first answer of the day took 23 seconds.
    timeout_s=45.0,
    statement="This information can be obtained free of charge from the ECB's website.",
)
BLS = Source(
    id="bls",
    name="US Bureau of Labor Statistics",
    url="https://www.bls.gov",
    licence="Public domain, citation requested",
    licence_url="https://www.bls.gov/bls/linksite.htm",
    # Also https://www.bls.gov/developers/termsOfService.htm. Both refuse scripts, so a person
    # read them. They ask for the source, the day of the download and the sentence below, word
    # for word; they forbid the logo, and citing BLS for modified data.
    terms_checked="2026-12-24",
    # Without a key the agency allows 25 requests a day.
    daily_cap=20,
    rate_per_min=5,
    burst=5,
    host="api.bls.gov",
    batch="source",
    whole=True,
    statement=(
        "Retrieved from BLS.gov on {fetched}. BLS.gov cannot vouch for the data or analyses "
        "derived from these data after the data have been retrieved from BLS.gov."
    ),
)
#: The sources whose terms of use were read. The others are written but not offered.
SOURCES: dict[str, Source] = {
    s.id: s for s in (EUROSTAT, STATCAN, ONS, ECB, BLS) if s.terms_checked
}


@dataclass(frozen=True)
class Area:
    code: str
    name: str
    #: The code Eurostat uses for it; empty where another agency is asked.
    eurostat: str
    #: Other names people search for.
    aliases: tuple[str, ...] = ()


_EU: tuple[Area, ...] = (
    Area("AT", "Austria", "AT"),
    Area("BE", "Belgium", "BE"),
    Area("BG", "Bulgaria", "BG"),
    Area("HR", "Croatia", "HR"),
    Area("CY", "Cyprus", "CY"),
    Area("CZ", "Czechia", "CZ", ("Czech Republic",)),
    Area("DK", "Denmark", "DK"),
    Area("EE", "Estonia", "EE"),
    Area("FI", "Finland", "FI"),
    Area("FR", "France", "FR"),
    Area("DE", "Germany", "DE"),
    Area("GR", "Greece", "EL"),
    Area("HU", "Hungary", "HU"),
    Area("IE", "Ireland", "IE"),
    Area("IT", "Italy", "IT"),
    Area("LV", "Latvia", "LV"),
    Area("LT", "Lithuania", "LT"),
    Area("LU", "Luxembourg", "LU"),
    Area("MT", "Malta", "MT"),
    Area("NL", "Netherlands", "NL"),
    Area("PL", "Poland", "PL"),
    Area("PT", "Portugal", "PT"),
    Area("RO", "Romania", "RO"),
    Area("SK", "Slovakia", "SK"),
    Area("SI", "Slovenia", "SI"),
    Area("ES", "Spain", "ES"),
    Area("SE", "Sweden", "SE"),
)
#: Eurostat allows commercial reuse for EU, EFTA and official candidate countries only: other
#: countries it lists (United States, Japan, Kosovo) must not be added here.
_OTHER: tuple[Area, ...] = (
    Area("AL", "Albania", "AL"),
    Area("BA", "Bosnia and Herzegovina", "BA"),
    Area("GE", "Georgia", "GE"),
    Area("IS", "Iceland", "IS"),
    Area("MD", "Moldova", "MD"),
    Area("ME", "Montenegro", "ME"),
    Area("MK", "North Macedonia", "MK"),
    Area("NO", "Norway", "NO"),
    Area("RS", "Serbia", "RS"),
    Area("CH", "Switzerland", "CH"),
    Area("TR", "Türkiye", "TR", ("Turkey", "Turkiye")),
    Area("UA", "Ukraine", "UA"),
)
_TOTALS: tuple[Area, ...] = (
    Area("EU", "European Union", "EU27_2020"),
    Area("EA", "Euro area", "EA21", ("Eurozone",)),
)
_CANADA = Area("CA", "Canada", "")
_UK = Area("GB", "United Kingdom", "", ("UK", "Britain", "Great Britain"))
_US = Area("US", "United States", "", ("USA", "America"))
TOTALS = frozenset(a.code for a in _TOTALS)
_EVERY_EU = frozenset(a.code for a in (*_EU, *_TOTALS))


@dataclass(frozen=True)
class Credit:
    """Who made a series that an agency only passes on, and the licence of that maker."""

    name: str
    licence: str
    licence_url: str


#: Business and consumer surveys: Eurostat publishes them but its own permission does not cover
#: "sources other than Eurostat"; the Commission's (CC BY 4.0) does. Checked 2026-12-24.
ECFIN = Credit(
    name="European Commission (DG ECFIN), via Eurostat",
    licence="Creative Commons Attribution 4.0 (CC BY 4.0)",
    licence_url="https://commission.europa.eu/legal-notice_en",
)

#: What a value is, and so how a change in it reads: `index` in percent, `percent` in percentage
#: points, `points` (a balance of answers) and `money` as a plain difference, since both can be
#: zero or negative.
Form = Literal["index", "percent", "points", "money"]
Every = Literal["month", "quarter"]
Change = Literal["", "YOY", "MOM", "QOQ"]


@dataclass(frozen=True)
class SeriesDef:
    code: str
    name: str
    #: Everyday words that find it in the symbol search.
    words: tuple[str, ...]
    unit: str
    dataset: str
    #: Every dimension of the dataset but place and time, so an answer has one value per period.
    params: tuple[tuple[str, str], ...]
    areas: frozenset[str]
    #: Words that mean nothing but this kind of series: they lead the search even without a
    #: country. Others ("energy", "retail") also name companies and funds.
    terms: tuple[str, ...] = ()
    form: Form = "index"
    decimals: int = 2
    #: A value per month or per quarter.
    every: Every = "month"
    source: Source = EUROSTAT
    credit: Credit | None = None
    #: The agency's id of the series, where it has one per area.
    ident: str = ""
    #: The page of the data, for people; empty when it follows from `dataset`.
    page: str = ""
    #: The agency's name of the product, for its notice.
    title: str = ""
    #: Published values are multiplied by this (thousands to millions).
    scale: float = 1.0
    #: Growth in percent, calculated here because the agency's service has levels only.
    growth: Literal["", "previous", "year"] = ""
    #: The change over a period this is, calculated here from the stored series of the same
    #: name; empty for what the agency publishes.
    change: Change = ""
    #: Agency codes of areas that this dataset names differently.
    geos: tuple[tuple[str, str], ...] = ()
    #: What the agency measures, where it differs from what people may expect.
    note: str = ""


def _prices(code: str) -> tuple[tuple[str, str], ...]:
    return (("freq", "M"), ("unit", "I25"), ("coicop18", code))


def _survey(indicator: str) -> tuple[tuple[str, str], ...]:
    return (("freq", "M"), ("indic", indicator), ("s_adj", "SA"))


def _jobless(age: str) -> tuple[tuple[str, str], ...]:
    return (("freq", "M"), ("s_adj", "SA"), ("age", age), ("unit", "PC_ACT"), ("sex", "T"))


def _gdp(unit: str) -> tuple[tuple[str, str], ...]:
    return (("freq", "Q"), ("unit", unit), ("s_adj", "SCA"), ("na_item", "B1GQ"))


# The areas of each series were checked against the agency's answers on 2026-12-24. Left out as
# no longer updated: house prices of Türkiye, retail sales of Bosnia and Herzegovina.
_HICP_AREAS = _EVERY_EU | {"AL", "CH", "GE", "IS", "ME", "MK", "NO", "RS", "TR"}
_SURVEY_AREAS = _EVERY_EU | {"AL", "ME", "MK", "RS", "TR"}
_JOBLESS_AREAS = _EVERY_EU | {"BA", "CH", "IS", "MK", "NO", "TR"}
_GDP_AREAS = _EVERY_EU | {"AL", "BA", "CH", "IS", "ME", "MK", "NO", "RS", "TR"}
#: Eurostat's permission leaves out trade declared by Switzerland, and by Austria in part.
_TRADE_AREAS = frozenset(a.code for a in _EU) - {"AT"}

#: Eurostat's series by code: also the names, search words and order of the other agencies'.
_EUROSTAT_SERIES: dict[str, SeriesDef] = {
    s.code: s
    for s in (
        SeriesDef(
            code="CONSUMER",
            name="Consumer prices (HICP)",
            words=("consumer", "prices"),
            terms=("cpi", "hicp", "inflation"),
            unit="Index, 2025 = 100",
            dataset="prc_hicp_minr",
            params=_prices("TOTAL"),
            areas=_HICP_AREAS,
            note="Harmonised index for comparing countries. It differs from the national CPI.",
        ),
        SeriesDef(
            code="CORE",
            name="Core consumer prices",
            words=("core", "prices", "consumer", "cpi", "hicp", "inflation"),
            unit="Index, 2025 = 100",
            dataset="prc_hicp_minr",
            params=_prices("TOT_X_NRG_FOOD"),
            areas=_HICP_AREAS,
            note="Harmonised index without energy, food, alcohol and tobacco.",
        ),
        SeriesDef(
            code="FOOD",
            name="Food prices",
            words=("food", "prices", "inflation"),
            unit="Index, 2025 = 100",
            dataset="prc_hicp_minr",
            params=_prices("FOOD"),
            areas=_HICP_AREAS,
            note="Consumer prices of food, including alcohol and tobacco.",
        ),
        SeriesDef(
            code="ENERGY",
            name="Energy prices",
            words=("energy", "prices", "inflation"),
            unit="Index, 2025 = 100",
            dataset="prc_hicp_minr",
            params=_prices("NRG"),
            areas=_HICP_AREAS,
            note="Consumer prices of electricity, gas, heating and motor fuel.",
        ),
        SeriesDef(
            code="PRODUCER",
            name="Producer prices",
            words=("prices", "inflation"),
            terms=("ppi", "producer"),
            unit="Index, 2021 = 100",
            dataset="sts_inppd_m",
            params=(
                ("freq", "M"),
                ("indic_bt", "PRC_PRR_DOM"),
                ("nace_r2", "B-E36"),
                ("s_adj", "NSA"),
                ("unit", "I21"),
            ),
            areas=_EVERY_EU | {"AL", "CH", "MD", "ME", "MK", "NO", "RS", "TR", "UA"},
            note="Industry, domestic market, not seasonally adjusted.",
        ),
        SeriesDef(
            code="HOUSES",
            name="House prices",
            words=("house", "houses", "housing", "home", "property", "prices"),
            terms=("hpi",),
            unit="Index, 2025 = 100",
            dataset="prc_hpi_q",
            params=(("freq", "Q"), ("purchase", "TOTAL"), ("unit", "I25_Q")),
            areas=(_EVERY_EU - {"GR"}) | {"CH", "IS", "NO"},
            every="quarter",
            note="New and existing homes bought by households, not adjusted for inflation.",
        ),
        SeriesDef(
            code="GDP",
            name="GDP growth, on a year earlier",
            words=("growth", "economy", "gross", "domestic", "product", "yearly"),
            terms=("gdp",),
            unit="% change on the same quarter a year earlier",
            dataset="namq_10_gdp",
            params=_gdp("CLV_PCH_SM"),
            areas=_GDP_AREAS,
            form="percent",
            decimals=1,
            every="quarter",
            note="Real growth, seasonally and calendar adjusted.",
        ),
        SeriesDef(
            code="GDPQTR",
            name="GDP growth, on the quarter before",
            words=("growth", "gross", "domestic", "product", "quarterly", "qoq"),
            terms=("gdp",),
            unit="% change on the quarter before",
            dataset="namq_10_gdp",
            params=_gdp("CLV_PCH_PRE"),
            areas=_GDP_AREAS,
            form="percent",
            decimals=1,
            every="quarter",
            note="Real growth, seasonally and calendar adjusted, not annualised.",
        ),
        SeriesDef(
            code="INDUSTRY",
            name="Industrial production",
            words=("industrial", "industry", "production", "output"),
            unit="Index, 2021 = 100",
            dataset="sts_inpr_m",
            params=(
                ("freq", "M"),
                ("indic_bt", "PRD"),
                ("nace_r2", "B-D"),
                ("s_adj", "SCA"),
                ("unit", "I21"),
            ),
            areas=_EVERY_EU | {"AL", "BA", "CH", "ME", "MK", "NO", "RS", "TR", "UA"},
            note="Seasonally and calendar adjusted.",
        ),
        SeriesDef(
            code="RETAIL",
            name="Retail sales",
            words=("retail", "sales", "shops", "spending"),
            unit="Index, 2021 = 100",
            dataset="sts_trtu_m",
            params=(
                ("freq", "M"),
                ("indic_bt", "VOL_SLS"),
                ("nace_r2", "G47"),
                ("s_adj", "SCA"),
                ("unit", "I21"),
            ),
            areas=_EVERY_EU | {"AL", "CH", "MD", "ME", "MK", "NO", "RS", "TR"},
            note="Volume sold, so without the effect of prices. Seasonally and calendar adjusted.",
        ),
        SeriesDef(
            code="JOBLESS",
            name="Unemployment rate",
            words=("jobs", "rate"),
            terms=("unemployment", "jobless"),
            unit="% of the labour force",
            dataset="une_rt_m",
            params=_jobless("TOTAL"),
            areas=_JOBLESS_AREAS,
            form="percent",
            decimals=1,
            note="Seasonally adjusted.",
        ),
        SeriesDef(
            code="YOUTH",
            name="Youth unemployment rate",
            words=("youth", "young", "unemployment", "jobless", "rate"),
            unit="% of the labour force under 25",
            dataset="une_rt_m",
            params=_jobless("Y_LT25"),
            areas=_JOBLESS_AREAS,
            form="percent",
            decimals=1,
            note="People under 25. Seasonally adjusted.",
        ),
        SeriesDef(
            code="SENTIMENT",
            name="Economic sentiment",
            words=("sentiment", "economic", "confidence", "survey", "esi"),
            unit="Index, long-term average = 100",
            dataset="ei_bssi_m_r2",
            params=_survey("BS-ESI-I"),
            areas=_SURVEY_AREAS,
            decimals=1,
            credit=ECFIN,
            note="Survey of companies and households. Seasonally adjusted.",
        ),
        SeriesDef(
            code="CONFIDENCE",
            name="Consumer confidence",
            words=("consumer", "confidence", "sentiment", "survey"),
            unit="Balance of positive and negative answers",
            dataset="ei_bssi_m_r2",
            params=_survey("BS-CSMCI-BAL"),
            areas=_SURVEY_AREAS,
            form="points",
            decimals=1,
            credit=ECFIN,
            note="Below zero, negative answers outweigh positive ones. Seasonally adjusted.",
        ),
        SeriesDef(
            code="BUSINESS",
            name="Industrial confidence",
            words=("business", "industrial", "industry", "confidence", "sentiment", "survey"),
            unit="Balance of positive and negative answers",
            dataset="ei_bssi_m_r2",
            params=_survey("BS-ICI-BAL"),
            areas=_SURVEY_AREAS,
            form="points",
            decimals=1,
            credit=ECFIN,
            note="Survey of manufacturers. Below zero, negative answers outweigh positive ones.",
        ),
        SeriesDef(
            code="YIELD",
            name="Government bond yield, about 10 years",
            words=(
                "yield",
                "yields",
                "bond",
                "bonds",
                "government",
                "govt",
                "interest",
                "10y",
                "rate",
            ),
            unit="% a year, average of the month",
            dataset="irt_lt_mcby_m",
            params=(("freq", "M"), ("int_rt", "MCBY")),
            areas=_EVERY_EU,
            form="percent",
            geos=(("EA", "EA"),),
            note="Long-term yield used for the EU's convergence criterion.",
        ),
        SeriesDef(
            code="DEBT",
            name="Government debt",
            words=("debt", "government", "public"),
            unit="% of GDP",
            dataset="gov_10q_ggdebt",
            params=(("freq", "Q"), ("na_item", "GD"), ("sector", "S13"), ("unit", "PC_GDP")),
            areas=_EVERY_EU | {"NO"},
            form="percent",
            decimals=1,
            every="quarter",
            note="Gross debt of the whole government sector.",
        ),
        SeriesDef(
            code="BUDGET",
            name="Government budget balance",
            words=("budget", "deficit", "surplus", "balance", "government", "public"),
            unit="% of GDP",
            dataset="gov_10q_ggnfa",
            params=(
                ("freq", "Q"),
                ("unit", "PC_GDP"),
                ("s_adj", "SCA"),
                ("sector", "S13"),
                ("na_item", "B9"),
            ),
            areas=_EVERY_EU | {"IS"},
            form="percent",
            decimals=1,
            every="quarter",
            note="Below zero is a deficit. Seasonally and calendar adjusted.",
        ),
        SeriesDef(
            code="TRADE",
            name="Trade balance",
            words=("trade", "balance", "exports", "imports"),
            unit="Million euro",
            dataset="ei_eteu27_2020_m",
            params=(
                ("freq", "M"),
                ("stk_flow", "BAL_RT"),
                ("unit", "MIO-EUR-SA"),
                ("partner", "WORLD"),
                ("indic", "ET-T"),
            ),
            areas=_TRADE_AREAS,
            form="money",
            decimals=0,
            note="Exports minus imports of goods, with all countries. Seasonally adjusted.",
        ),
    )
}


def _like(code: str, source: Source, area: str, ident: str, **over: Any) -> SeriesDef:
    """The series another agency publishes under the same name. `over` always says the unit and
    the note: definitions differ between agencies."""
    base = _EUROSTAT_SERIES[code]
    return replace(
        base,
        **{
            "source": source,
            "areas": frozenset({area}),
            "ident": ident,
            "params": (),
            "geos": (),
            "credit": None,
            **over,
        },
    )


def _canada(code: str, vector: int, table: str, title: str, **over: Any) -> SeriesDef:
    page = f"https://www150.statcan.gc.ca/t1/tbl1/en/tv.action?pid={table.replace('-', '')}01"
    over = {"dataset": f"Table {table}-01", "page": page, "title": title, **over}
    return _like(code, STATCAN, "CA", str(vector), **over)


_CA_CPI = ("18-10-0004", "Consumer Price Index, monthly, not seasonally adjusted")
_CA_JOBS = (
    "14-10-0287",
    "Labour force characteristics, monthly, seasonally adjusted and trend-cycle",
)
_CA_GDP = ("36-10-0104", "Gross domestic product, expenditure-based, Canada, quarterly")

_STATCAN_SERIES = (
    _canada(
        "CONSUMER",
        41690973,
        *_CA_CPI,
        name="Consumer prices (CPI)",
        unit="Index, 2002 = 100",
        decimals=1,
        note="Not seasonally adjusted.",
    ),
    _canada(
        "CORE",
        41691233,
        *_CA_CPI,
        unit="Index, 2002 = 100",
        decimals=1,
        note="Without food and energy, not seasonally adjusted.",
    ),
    _canada(
        "FOOD",
        41690974,
        *_CA_CPI,
        unit="Index, 2002 = 100",
        decimals=1,
        note="Food, including restaurants, not seasonally adjusted.",
    ),
    _canada(
        "ENERGY",
        41691239,
        *_CA_CPI,
        unit="Index, 2002 = 100",
        decimals=1,
        note="Not seasonally adjusted.",
    ),
    _canada(
        "PRODUCER",
        1230995983,
        "18-10-0265",
        "Industrial product price index, by major product group, monthly",
        unit="Index, January 2020 = 100",
        decimals=1,
        note="Prices at the factory gate, not seasonally adjusted.",
    ),
    _canada(
        "HOUSES",
        111955442,
        "18-10-0205",
        "New housing price index, monthly",
        name="New house prices",
        unit="Index, December 2016 = 100",
        decimals=1,
        every="month",
        note="New homes only, house and land.",
    ),
    _canada(
        "GDP",
        62305752,
        *_CA_GDP,
        growth="year",
        note="Real growth, calculated by TickerGlass from the seasonally adjusted level.",
    ),
    _canada(
        "GDPQTR",
        62305752,
        *_CA_GDP,
        growth="previous",
        note="Real growth, not annualised, calculated by TickerGlass from the seasonally "
        "adjusted level.",
    ),
    _canada(
        "INDUSTRY",
        65201219,
        "36-10-0434",
        "Gross domestic product (GDP) at basic prices, by industry, monthly",
        unit="Million chained (2017) dollars, annual rate",
        decimals=0,
        note="Real output of industry, seasonally adjusted.",
    ),
    _canada(
        "RETAIL",
        1446859483,
        "20-10-0056",
        "Monthly retail trade sales by province and territory",
        unit="Million Canadian dollars",
        decimals=0,
        scale=0.001,
        note="Sales at current prices, so price rises count. Seasonally adjusted.",
    ),
    _canada(
        "JOBLESS",
        2062815,
        *_CA_JOBS,
        unit="% of the labour force",
        note="People of 15 and over. Seasonally adjusted.",
    ),
    _canada(
        "YOUTH",
        2062842,
        *_CA_JOBS,
        unit="% of the labour force aged 15 to 24",
        note="People aged 15 to 24. Seasonally adjusted.",
    ),
    _canada(
        "TRADE",
        87008984,
        "12-10-0011",
        "International merchandise trade for all countries and by Principal Trading "
        "Partners, monthly",
        unit="Million Canadian dollars",
        note="Exports minus imports of goods, balance of payments basis. Seasonally adjusted.",
    ),
)


def _uk(code: str, path: str, **over: Any) -> SeriesDef:
    series, dataset = path.rsplit("/", 2)[1:]
    page = f"https://www.ons.gov.uk/{path}"
    over = {"dataset": f"{series} ({dataset})".upper(), "page": page, **over}
    return _like(code, ONS, "GB", path, **over)


_UK_PRICES = "economy/inflationandpriceindices/timeseries"
_UK_JOBS = "employmentandlabourmarket/peoplenotinwork/unemployment/timeseries"
_UK_GDP = "economy/grossdomesticproductgdp/timeseries"

_ONS_SERIES = (
    _uk(
        "CONSUMER",
        f"{_UK_PRICES}/d7bt/mm23",
        name="Consumer prices (CPI)",
        unit="Index, 2015 = 100",
        decimals=1,
        note="Not seasonally adjusted.",
    ),
    _uk(
        "CORE",
        f"{_UK_PRICES}/dkc6/mm23",
        unit="Index, 2015 = 100",
        decimals=1,
        note="Without energy, food, alcohol and tobacco.",
    ),
    _uk(
        "FOOD",
        f"{_UK_PRICES}/d7bu/mm23",
        unit="Index, 2015 = 100",
        decimals=1,
        note="Food and non-alcoholic drinks.",
    ),
    _uk(
        "PRODUCER",
        f"{_UK_PRICES}/gb7s/ppi",
        unit="Index, 2015 = 100",
        decimals=1,
        note="Manufactured products sold in the UK, without duty.",
    ),
    _uk("GDP", f"{_UK_GDP}/ihyr/pn2", note="Real growth, seasonally adjusted."),
    _uk("GDPQTR", f"{_UK_GDP}/ihyq/pn2", note="Real growth, seasonally adjusted, not annualised."),
    _uk(
        "INDUSTRY",
        "economy/economicoutputandproductivity/output/timeseries/k222/diop",
        unit="Index, base year = 100",
        decimals=1,
        note="Volume, seasonally adjusted.",
    ),
    _uk(
        "RETAIL",
        "businessindustryandtrade/retailindustry/timeseries/j5ek/drsi",
        unit="Index, base year = 100",
        decimals=1,
        note="Volume sold including fuel, so without the effect of prices. Seasonally adjusted.",
    ),
    _uk(
        "JOBLESS",
        f"{_UK_JOBS}/mgsx/lms",
        unit="% of the labour force",
        note="Average of three months, dated on the middle one. Seasonally adjusted.",
    ),
    _uk(
        "YOUTH",
        f"{_UK_JOBS}/mgwy/lms",
        unit="% of the labour force aged 16 to 24",
        note="Average of three months, dated on the middle one. Seasonally adjusted.",
    ),
    _uk(
        "DEBT",
        "economy/governmentpublicsectorandtaxes/publicsectorfinance/timeseries/hf6x/pusf",
        every="month",
        note="Net debt of the public sector without public sector banks.",
    ),
    _uk(
        "TRADE",
        "economy/nationalaccounts/balanceofpayments/timeseries/ikbj/mret",
        unit="Million pounds",
        note="Exports minus imports of goods and services. Seasonally adjusted.",
    ),
)

_ECB_SERIES = (
    SeriesDef(
        code="RATE",
        name="Central bank rate",
        words=("central", "bank", "interest", "key", "policy", "deposit", "rate"),
        terms=("ecb",),
        unit="% a year",
        dataset="FM.D.U2.EUR.4F.KR.DFR.LEV",
        ident="FM/D.U2.EUR.4F.KR.DFR.LEV",
        page="https://data.ecb.europa.eu/data/datasets/FM/FM.D.U2.EUR.4F.KR.DFR.LEV",
        params=(),
        areas=frozenset({"EA"}),
        form="percent",
        source=ECB,
        note="The ECB's deposit facility rate, as it stood at the end of each month.",
    ),
)


def _usa(code: str, ident: str, **over: Any) -> SeriesDef:
    page = f"https://data.bls.gov/timeseries/{ident}"
    return _like(code, BLS, "US", ident, **{"dataset": ident, "page": page, **over})


_US_CPI = "Index, 1982-84 = 100"
_BLS_SERIES = (
    _usa(
        "CONSUMER",
        "CUUR0000SA0",
        name="Consumer prices (CPI-U)",
        unit=_US_CPI,
        note="All urban consumers, not seasonally adjusted.",
    ),
    _usa(
        "CORE",
        "CUUR0000SA0L1E",
        unit=_US_CPI,
        note="Without food and energy, not seasonally adjusted.",
    ),
    _usa("FOOD", "CUUR0000SAF1", unit=_US_CPI, note="Not seasonally adjusted."),
    _usa("ENERGY", "CUUR0000SA0E", unit=_US_CPI, note="Not seasonally adjusted."),
    _usa(
        "PRODUCER",
        "WPUFD4",
        unit="Index, November 2009 = 100",
        note="Final demand, not seasonally adjusted. Revised for four months.",
    ),
    _usa(
        "JOBLESS",
        "LNS14000000",
        unit="% of the labour force",
        note="People of 16 and over. Seasonally adjusted.",
    ),
    _usa(
        "YOUTH",
        "LNS14024887",
        unit="% of the labour force aged 16 to 24",
        note="People aged 16 to 24. Seasonally adjusted.",
    ),
    SeriesDef(
        code="PAYROLLS",
        name="Jobs outside farming",
        words=("jobs", "employment", "nonfarm", "farm"),
        terms=("payrolls", "payroll", "nfp"),
        unit="Thousand jobs",
        dataset="CES0000000001",
        ident="CES0000000001",
        page="https://data.bls.gov/timeseries/CES0000000001",
        params=(),
        areas=frozenset({"US"}),
        form="money",
        decimals=0,
        source=BLS,
        note="Employees on nonfarm payrolls. Seasonally adjusted, revised for two months.",
    ),
)

#: Every series that is offered.
SERIES: tuple[SeriesDef, ...] = tuple(
    k
    for k in (
        *_ECB_SERIES,
        *_EUROSTAT_SERIES.values(),
        *_STATCAN_SERIES,
        *_ONS_SERIES,
        *_BLS_SERIES,
    )
    if k.source.id in SOURCES
)
#: Series whose change over a period says something: levels that are always above zero. Rates and
#: balances are changes or differences already.
_CHANGING = frozenset(
    ("CONSUMER", "CORE", "FOOD", "ENERGY", "PRODUCER", "HOUSES", "INDUSTRY", "RETAIL", "PAYROLLS")
)


def _change(kind: SeriesDef, change: Change) -> SeriesDef:
    name, period = {
        "YOY": ("yearly change", "same month a year earlier"),
        "MOM": ("monthly change", "month before"),
        "QOQ": ("quarterly change", "quarter before"),
    }[change]
    if change == "YOY" and kind.every == "quarter":
        period = "same quarter a year earlier"
    # Jobs added in a month are reported as a number, not in percent.
    number = kind.form == "money" and kind.code == "PAYROLLS" and change == "MOM"
    return replace(
        kind,
        code=f"{kind.code}.{change}",
        name=f"{kind.name}, {name}",
        unit=f"{kind.unit}, change on the {period}" if number else f"% on the {period}",
        form="money" if number else "percent",
        decimals=0 if number else 1,
        note=f"{kind.note} The change is calculated by TickerGlass from the published values, "
        "so it can differ slightly from the figure the agency announces.".strip(),
        change=change,
    )


def changes_of(kind: SeriesDef) -> tuple[SeriesDef, ...]:
    """The changes offered for a published series."""
    if kind.change or kind.code not in _CHANGING:
        return ()
    return _change(kind, "YOY"), _change(kind, "QOQ" if kind.every == "quarter" else "MOM")


_BY_KEY: dict[tuple[str, str], SeriesDef] = {
    (a, k.code): k for kind in SERIES for k in (kind, *changes_of(kind)) for a in kind.areas
}
_WITH_SERIES = frozenset(a for a, _ in _BY_KEY)
#: Areas by code, in the order the settings list them.
AREAS: dict[str, Area] = {
    a.code: a
    for a in (
        *_TOTALS,
        *sorted((*_EU, *_OTHER, _CANADA, _UK, _US), key=lambda a: a.name.casefold()),
    )
    if a.code in _WITH_SERIES
}


@dataclass(frozen=True)
class Series:
    """One series of one area: what a `STATS:` symbol names."""

    area: Area
    kind: SeriesDef

    @cached_property
    def symbol(self) -> str:
        return stats_symbol(self.area.code, self.kind.code)

    @cached_property
    def base(self) -> "Series":
        """The published series this is, or is calculated from: the one that is stored."""
        if not self.kind.change:
            return self
        return Series(self.area, _BY_KEY[self.area.code, self.kind.code.split(".")[0]])

    @cached_property
    def variants(self) -> tuple["Series", ...]:
        """The published series and its changes; empty when it has none."""
        base = self.base.kind
        made = [Series(self.area, _BY_KEY[self.area.code, k.code]) for k in changes_of(base)]
        return (self.base, *made) if made else ()

    @property
    def geo(self) -> str:
        """The agency's code of the area in this dataset."""
        return dict(self.kind.geos).get(self.area.code, self.area.eurostat)

    @property
    def name(self) -> str:
        return f"{self.area.name} · {self.kind.name}"


def find_series(symbol: str) -> Series | None:
    """The catalogue entry of a `STATS:` symbol; None when it is malformed, unknown, or not
    published for that area."""
    parsed = parse_stats(symbol)
    if parsed is None:
        return None
    area, kind = AREAS.get(parsed[0]), _BY_KEY.get(parsed)
    return Series(area, kind) if area is not None and kind is not None else None


def all_series() -> list[Series]:
    """Every published series; changes are not listed (`Series.variants`)."""
    return [Series(a, k) for a in AREAS.values() for k in SERIES if a.code in k.areas]
