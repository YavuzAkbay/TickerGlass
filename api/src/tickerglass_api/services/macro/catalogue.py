"""Which releases the economic calendar lists: feed title to slug, display name and impact.
A title that matches nothing is dropped."""

import re
from dataclasses import dataclass
from typing import Literal

Impact = Literal["high", "medium", "low"]
#: Lowest first: `GET /api/calendar/macro?impact=` is a minimum level.
IMPACTS: tuple[Impact, ...] = ("low", "medium", "high")


@dataclass(frozen=True)
class Release:
    slug: str
    name: str
    impact: Impact


@dataclass(frozen=True)
class MacroEvent:
    slug: str
    title: str
    impact: Impact
    #: Unix seconds UTC.
    t: int
    #: Reference period as shown ("November 2026", "3rd Quarter 2026"), when the source has one.
    period: str | None = None


_RELEASES = (
    Release("fomc_decision", "FOMC rate decision", "high"),
    Release("empsit", "Employment Situation", "high"),
    Release("cpi", "Consumer Price Index", "high"),
    Release("gdp", "GDP", "high"),
    Release("personal_income", "Personal Income and Outlays (PCE)", "high"),
    Release("retail_sales", "Retail Sales (advance)", "high"),
    Release("ppi", "Producer Price Index", "medium"),
    Release("jolts", "Job Openings and Labor Turnover", "medium"),
    Release("eci", "Employment Cost Index", "medium"),
    Release("fomc_minutes", "FOMC Minutes", "medium"),
    Release("durable_goods", "Durable Goods (advance)", "medium"),
    Release("housing_starts", "Housing Starts", "medium"),
    Release("new_home_sales", "New Home Sales", "medium"),
    Release("jobless_claims", "Weekly Jobless Claims", "medium"),
    Release("industrial_production", "Industrial Production", "medium"),
    Release("trade_balance", "U.S. International Trade", "medium"),
    Release("beige_book", "Beige Book", "low"),
    Release("import_prices", "Import and Export Prices", "low"),
    Release("productivity", "Productivity and Costs", "low"),
    Release("construction_spending", "Construction Spending", "low"),
    Release("factory_orders", "Factory Orders", "low"),
    Release("business_inventories", "Business Inventories", "low"),
    Release("wholesale_trade", "Wholesale Trade", "low"),
)
RELEASES: dict[str, Release] = {r.slug: r for r in _RELEASES}

_MONTH = "(?:January|February|March|April|May|June|July|August|September|October|November|December)"
#: National GDP only: not "GDP by County", "Gross Domestic Product by State", "... for Puerto Rico".
_BEA_GDP = re.compile(
    r"^(?:GDP \((?:Advance|Second|Third|Initial|Updated) Estimate\)"
    r"|Gross Domestic Product, \d(?:st|nd|rd|th) Quarter)"
)
_QUARTER = re.compile(r"(\d(?:st|nd|rd|th) Quarter)(?: and Year)? (\d{4})")
_PERIOD = re.compile(rf"({_MONTH}(?: and {_MONTH})?)(?: and Annual)? (\d{{4}})")
_ESTIMATE = re.compile(r"\((Advance|Second|Third|Initial|Updated) Estimate\)")
_BEA_TRADE = "U.S. International Trade in Goods and Services, "

#: Census indicator name (start of it) to slug. Census trade rows are left to BEA.
_CENSUS = (
    ("Advance Monthly Sales for Retail and Food Services", "retail_sales"),
    ("Advance Report on Durable Goods", "durable_goods"),
    ("New Residential Construction", "housing_starts"),
    ("New Residential Sales", "new_home_sales"),
    ("Construction Spending", "construction_spending"),
    ("Full Report - Manufacturers' Shipments", "factory_orders"),
    ("Manufacturing and Trade: Inventories and Sales", "business_inventories"),
    ("Monthly Wholesale Trade", "wholesale_trade"),
)


def event(slug: str, t: int, period: str | None = None, *, name: str | None = None) -> MacroEvent:
    release = RELEASES[slug]
    return MacroEvent(slug, name or release.name, release.impact, t, period)


def bea_event(summary: str, t: int) -> MacroEvent | None:
    title = " ".join(summary.split())
    month = _PERIOD.search(title)
    if _BEA_GDP.match(title):
        quarter = _QUARTER.search(title)
        estimate = _ESTIMATE.search(title)
        name = f"GDP ({estimate[1].lower()} estimate)" if estimate else None
        return event("gdp", t, f"{quarter[1]} {quarter[2]}" if quarter else None, name=name)
    period = f"{month[1]} {month[2]}" if month else None
    if title.startswith("Personal Income and Outlays,"):
        return event("personal_income", t, period)
    # "..., Annual Update" is a revision, not the monthly release.
    if title.startswith(_BEA_TRADE) and period:
        return event("trade_balance", t, period)
    return None


def census_event(indicator: str, t: int, period: str | None) -> MacroEvent | None:
    name = " ".join(indicator.split())
    for prefix, slug in _CENSUS:
        if name.startswith(prefix):
            return event(slug, t, period)
    return None


def fed_slug(title: str) -> str | None:
    """Slug of a title of the Fed's `calendar.json` (FOMC meetings come from the HTML page)."""
    name = " ".join(title.split()).casefold()
    if name == "fomc minutes":
        return "fomc_minutes"
    if name == "beige book":
        return "beige_book"
    if name.startswith("g.17"):
        return "industrial_production"
    return None
