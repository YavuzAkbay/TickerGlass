"""The provider assembles annual and quarterly statements from yfinance frames."""

from datetime import date
from typing import Any

import pandas as pd
import pytest
import yfinance as yf

from tickerglass_api.providers.base import SymbolNotFound
from tickerglass_api.providers.yahoo import YahooProvider, _filing_dates


def _frame(rows: dict[str, list[float]], periods: list[str]) -> pd.DataFrame:
    """A statement frame: one column per period, one row index entry per line item."""
    return pd.DataFrame(
        {p: [values[i] for values in rows.values()] for i, p in enumerate(periods)},
        index=list(rows),
    )


class StubTicker:
    """Just enough of yfinance's Ticker for fundamentals()."""

    def __init__(self, symbol: str) -> None:
        self.symbol = symbol

    info: dict[str, Any] = {"quoteType": "EQUITY", "longName": "Stub Corp"}
    income_stmt = _frame({"Total Revenue": [100.0, 90.0]}, ["2024-12-31", "2023-12-31"])
    balance_sheet = _frame({"Total Debt": [5.0, 4.0]}, ["2024-12-31", "2023-12-31"])
    cashflow = _frame({"Operating Cash Flow": [7.0, 6.0]}, ["2024-12-31", "2023-12-31"])
    quarterly_income_stmt = _frame({"Total Revenue": [30.0]}, ["2024-09-30"])
    quarterly_balance_sheet = _frame({"Total Debt": [2.0]}, ["2024-09-30"])
    quarterly_cashflow = _frame({"Operating Cash Flow": [3.0]}, ["2024-09-30"])


@pytest.fixture
def provider(monkeypatch: pytest.MonkeyPatch) -> YahooProvider:
    monkeypatch.setattr(yf, "Ticker", StubTicker)
    return YahooProvider(min_interval=0, retries=1)


def test_fundamentals_assembles_annual_and_quarterly(provider: YahooProvider) -> None:
    out = provider.fundamentals("AAPL")
    assert out["info"]["longName"] == "Stub Corp"
    fin = out["financials"]
    assert fin["income"]["periods"] == ["2024-12-31", "2023-12-31"]
    assert fin["income"]["rows"]["Total Revenue"] == [100.0, 90.0]
    assert fin["balance"]["rows"]["Total Debt"] == [5.0, 4.0]
    quarterly = fin["quarterly"]
    assert quarterly["income"]["periods"] == ["2024-09-30"]
    assert quarterly["income"]["rows"]["Total Revenue"] == [30.0]
    assert quarterly["balance"]["rows"]["Total Debt"] == [2.0]
    assert quarterly["cashflow"]["rows"]["Operating Cash Flow"] == [3.0]


def test_all_statements_empty_is_unknown(
    provider: YahooProvider, monkeypatch: pytest.MonkeyPatch
) -> None:
    for name in (
        "income_stmt",
        "balance_sheet",
        "cashflow",
        "quarterly_income_stmt",
        "quarterly_balance_sheet",
        "quarterly_cashflow",
    ):
        monkeypatch.setattr(StubTicker, name, pd.DataFrame())
    monkeypatch.setattr(StubTicker, "info", {"quoteType": None})
    with pytest.raises(SymbolNotFound):
        provider.fundamentals("NOPE")


def _filing(typ: str, day: str) -> dict[str, Any]:
    return {"type": typ, "date": date.fromisoformat(day), "title": "x"}


FILINGS = [
    _filing("8-K", "2024-11-02"),
    _filing("10-K", "2024-11-01"),
    _filing("10-Q", "2024-08-02"),
    _filing("10-Q", "2024-02-02"),
    _filing("10-K/A", "2024-03-01"),  # an amendment is not the report
    _filing("10-K", "2023-11-03"),
    _filing("10-Q", "2023-08-04"),
    _filing("DEF 14A", "2024-01-15"),
]


def test_filing_dates_match_each_period_to_its_report() -> None:
    # Yahoo lists newest first; the May 2024 10-Q is missing from the list.
    periods = ["2024-09-30", "2024-06-30", "2024-03-31", "2023-12-31", "2023-09-30", "2023-06-30"]
    got = _filing_dates(periods, FILINGS, quarterly=True)
    assert got == [
        "2024-11-01",  # fiscal Q4 is covered by the 10-K
        "2024-08-02",
        None,  # nothing listed within the window before the next period ends
        "2024-02-02",
        "2023-11-03",
        "2023-08-04",
    ]


def test_filing_dates_of_annual_periods_use_the_annual_report_only() -> None:
    got = _filing_dates(["2024-09-30", "2023-09-30", "2022-09-30"], FILINGS, quarterly=False)
    assert got == ["2024-11-01", "2023-11-03", None]


def test_filing_dates_ignore_filings_before_the_period_or_far_after() -> None:
    late = [_filing("10-K", "2025-06-30")]  # 9 months after: another report
    assert _filing_dates(["2024-12-31"], late, quarterly=False) == [None]
    early = [_filing("10-Q", "2024-12-30")]
    assert _filing_dates(["2024-12-31"], early, quarterly=True) == [None]
    # Epoch timestamps work when `date` is absent; nothing listed means nothing known.
    epoch = [{"type": "10-Q", "epochDate": 1_714_521_600}]  # 2024-05-01
    assert _filing_dates(["2024-03-31"], epoch, quarterly=True) == ["2024-05-01"]
    assert _filing_dates(["2024-03-31"], [], quarterly=True) == [None]


def test_fundamentals_carry_filing_dates(monkeypatch: pytest.MonkeyPatch) -> None:
    class Filed(StubTicker):
        def get_sec_filings(self) -> list[dict[str, Any]]:
            return [_filing("10-K", "2025-02-14"), _filing("10-Q", "2024-11-08")]

    monkeypatch.setattr(yf, "Ticker", Filed)
    out = YahooProvider(min_interval=0, retries=1).fundamentals("AAPL")
    fin = out["financials"]
    # The annual period of 2024-12-31 was filed 2025-02-14; 2023 has no listed report.
    assert fin["income"]["availableAt"] == ["2025-02-14", None]
    assert fin["quarterly"]["income"]["availableAt"] == ["2024-11-08"]
    assert fin["balance"]["availableAt"] == ["2025-02-14", None]


def test_fundamentals_without_filings_omit_availability(
    provider: YahooProvider, monkeypatch: pytest.MonkeyPatch
) -> None:
    def broken(self: StubTicker) -> list[dict[str, Any]]:
        raise RuntimeError("no filings")

    monkeypatch.setattr(StubTicker, "get_sec_filings", broken, raising=False)
    fin = provider.fundamentals("AAPL")["financials"]
    assert "availableAt" not in fin["income"]
    assert fin["income"]["rows"]["Total Revenue"] == [100.0, 90.0]
    assert "availableAt" not in fin["quarterly"]["income"]
