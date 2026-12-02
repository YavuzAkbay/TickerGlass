"""Build bars of an interval the upstream does not serve from a finer one it does.

All rules keep the bar timestamp convention (unix seconds of the bar's open, daily and
longer bars at exchange-local midnight) and aggregate open first, high max, low min,
close last, adj_close last, volume sum.
"""

from datetime import date, datetime, time, timedelta
from typing import Literal
from zoneinfo import ZoneInfo

import numpy as np
import pandas as pd

from .base import BAR_COLUMNS

Rule = Literal["epoch", "session", "quarter", "day", "week"]
_EPOCH_DAY = date(1970, 1, 1)

_AGG = {
    "open": "first",
    "high": "max",
    "low": "min",
    "close": "last",
    "adj_close": "last",
    "volume": "sum",
}


def resample_bars(df: pd.DataFrame, rule: Rule, factor: int, tz: str) -> pd.DataFrame:
    """Aggregate `df` (BAR_COLUMNS, any order) into bars of the target length.

    - `"epoch"`: `factor` minutes, buckets aligned to the unix epoch (1m -> 2m).
    - `"session"`: `factor` minutes, buckets anchored at the first bar of each exchange-local
      day in `tz`, so every session starts on a bucket edge whatever its open time (30m -> 90m).
      The last bucket of a day may be shorter.
    - `"quarter"`: `factor` calendar months counted from January in `tz`, stamped at the
      local midnight of the bucket's first day (1mo -> 3mo, `factor=3`).
    - `"day"` / `"week"` (`factor=1`): exchange-local calendar days / weeks starting
      Monday in `tz`, stamped at the local midnight of the day / Monday.

    Buckets without source bars are absent. Returns an empty BAR_COLUMNS frame for no input.
    """
    if factor < 1:
        raise ValueError(f"factor must be positive, got {factor}")
    if rule not in ("epoch", "session", "quarter", "day", "week"):
        raise ValueError(f"unknown resample rule {rule!r}")
    if rule in ("day", "week") and factor != 1:
        raise ValueError(f"rule {rule!r} takes factor 1, got {factor}")
    if df.empty:
        return pd.DataFrame(columns=BAR_COLUMNS)
    frame = df.sort_values("ts").drop_duplicates("ts", keep="last").reset_index(drop=True)
    ts = frame["ts"].to_numpy(dtype="int64")
    if rule == "epoch":
        step = factor * 60
        start = ts - ts % step
    elif rule == "session":
        step = factor * 60
        local = pd.to_datetime(ts, unit="s", utc=True).tz_convert(tz)
        day = pd.Series(local.date, index=frame.index)
        anchor = pd.Series(ts, index=frame.index).groupby(day).transform("min").to_numpy()
        start = anchor + (ts - anchor) // step * step
    elif rule in ("day", "week"):
        zone = ZoneInfo(tz)
        local = pd.to_datetime(ts, unit="s", utc=True).tz_convert(zone)
        days = local.tz_localize(None).to_numpy().astype("datetime64[D]").astype("int64")
        if rule == "week":
            days = days - (days + 3) % 7  # 1970-01-01 was a Thursday
        unique, inverse = np.unique(days, return_inverse=True)
        stamps = np.array(
            [
                datetime.combine(_EPOCH_DAY + timedelta(days=int(d)), time(0), zone).timestamp()
                for d in unique
            ],
            dtype="int64",
        )
        start = stamps[inverse]
    else:
        zone = ZoneInfo(tz)
        local = pd.to_datetime(ts, unit="s", utc=True).tz_convert(zone)
        months = np.asarray(local.year, dtype="int64") * 12 + np.asarray(local.month) - 1
        first = months - months % factor
        start = np.array(
            [datetime(int(m // 12), int(m % 12) + 1, 1, tzinfo=zone).timestamp() for m in first],
            dtype="int64",
        )
    out = frame.assign(start=start).groupby("start", sort=True).agg(_AGG)
    out.insert(0, "ts", out.index.to_numpy(dtype="int64"))
    return out.reset_index(drop=True)[BAR_COLUMNS]
