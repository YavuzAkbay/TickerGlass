from typing import Any

import pytest

from tickerglass_api.providers.yahoo import _futures_session


@pytest.mark.parametrize(
    ("meta", "session"),
    [
        ({"instrumentType": "FUTURE", "exchangeTimezoneName": "America/New_York"}, "1800-1700"),
        ({"instrumentType": "FUTURE", "exchangeTimezoneName": "America/Chicago"}, "1700-1600"),
        ({"instrumentType": "FUTURE", "exchangeTimezoneName": "Europe/London"}, None),
        ({"instrumentType": "EQUITY", "exchangeTimezoneName": "America/New_York"}, None),
        ({}, None),
    ],
)
def test_futures_session(meta: dict[str, Any], session: str | None) -> None:
    assert _futures_session(meta) == session
