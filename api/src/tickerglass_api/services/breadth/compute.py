"""Market breadth maths (docs/breadth.md): pure functions, no I/O.

`compute_counts` turns the daily closes of a universe's members into one row of raw counts per
session day; `derive` turns stored count rows into the value series of one metric. Only the
counts are stored, so a cumulative or smoothed series stays consistent when the window of
history shifts.

Definitions, per day, over members with a bar that day and the bar before it (their own
previous bar):
- `adv` / `dec` / `unch`: close above / below / equal to the previous close.
- `aboveN` of `nN`: close above the simple average of the last N closes (itself included),
  among members with at least N bars up to that day (`nN`). N is 20, 50, 200.
- `highs` / `lows`: close above the highest / below the lowest close of the 252 bars before
  the day, among members with those 252 prior bars (`n52`). Close-based, so a day's high or
  low wick does not count.
A day where fewer than half of the universe's members have a counted bar is skipped.
"""

from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from datetime import date
from math import isfinite

import pandas as pd

#: Moving-average lengths of the `ABOVE<N>` metrics.
SMA_WINDOWS = (20, 50, 200)
#: Prior bars a new high / low is measured against (one trading year).
YEAR_BARS = 252
#: Smallest share of a universe's members with a counted bar for a day to be kept.
MIN_COVERAGE = 0.5
#: Lengths of the two exponential averages of the McClellan oscillator.
MCO_FAST = 19
MCO_SLOW = 39

_COUNT_FIELDS = (
    "members",
    "adv",
    "dec",
    "unch",
    "above20",
    "above50",
    "above200",
    "n20",
    "n50",
    "n200",
    "highs",
    "lows",
    "n52",
)


@dataclass(frozen=True)
class SymbolSeries:
    """Daily closes of one symbol: ascending, unique session dates."""

    days: Sequence[date]
    close: Sequence[float]


@dataclass(frozen=True)
class DayCounts:
    """The raw counts of one universe on one session day."""

    day: date
    #: Members with a bar that day and a previous one.
    members: int
    adv: int
    dec: int
    unch: int
    above20: int
    above50: int
    above200: int
    n20: int
    n50: int
    n200: int
    highs: int
    lows: int
    n52: int


def compute_counts(series: Mapping[str, SymbolSeries], universe_size: int) -> list[DayCounts]:
    """Counts per session day, ascending, of `series` (see `counts_from_flags`)."""
    flags = (symbol_flags(item) for item in series.values())
    return counts_from_flags([f for f in flags if f is not None], universe_size)


def counts_from_flags(flags: Sequence[pd.DataFrame], universe_size: int) -> list[DayCounts]:
    """Counts per session day, ascending, summed over the per-symbol `symbol_flags` frames.
    `universe_size` is the number of members of the universe that can have data (also those
    without any): a day counted for fewer than `MIN_COVERAGE` of them is left out."""
    if universe_size <= 0 or not flags:
        return []
    totals = pd.concat(flags).astype("int64").groupby(level=0).sum().sort_index()
    out: list[DayCounts] = []
    for day, row in totals.iterrows():
        if row["members"] < MIN_COVERAGE * universe_size:
            continue
        values = {name: int(row[name]) for name in _COUNT_FIELDS}
        out.append(DayCounts(day=day, **values))  # type: ignore[arg-type]
    return out


def symbol_flags(item: SymbolSeries) -> pd.DataFrame | None:
    """One 0/1 row per counted day of the symbol (indexed by date, small ints), None when it
    has none. Independent of any universe: compute once per symbol and reuse."""
    pairs = [(d, float(c)) for d, c in zip(item.days, item.close, strict=True) if isfinite(c)]
    if len(pairs) < 2:
        return None
    index = [d for d, _ in pairs]
    close = pd.Series([c for _, c in pairs], index=index, dtype="float64")
    prev = close.shift(1)
    counted = prev.notna()
    flags: dict[str, pd.Series] = {
        "members": counted,
        "adv": close > prev,
        "dec": close < prev,
        "unch": counted & (close == prev),
    }
    for n in SMA_WINDOWS:
        sma = close.rolling(n).mean()
        flags[f"n{n}"] = counted & sma.notna()
        flags[f"above{n}"] = close > sma
    window = prev.rolling(YEAR_BARS)
    high, low = window.max(), window.min()
    flags["n52"] = counted & high.notna()
    flags["highs"] = close > high
    flags["lows"] = close < low
    frame = pd.DataFrame(flags).astype("int8")
    return frame.iloc[1:]


# -- derived series ---------------------------------------------------------


def _high_low(row: DayCounts, metric: str) -> float:
    if metric == "HIGHS":
        return float(row.highs)
    if metric == "LOWS":
        return float(row.lows)
    return float(row.highs - row.lows)


def ratio_adjusted_net(row: DayCounts) -> float:
    """`1000 * (adv - dec) / (adv + dec)`, 0 on a day nothing moved."""
    moved = row.adv + row.dec
    return 1000.0 * (row.adv - row.dec) / moved if moved else 0.0


def ema(values: Sequence[float], length: int) -> list[float | None]:
    """Exponential average with factor `2 / (length + 1)`, seeded with the plain average of the
    first `length` values: None before that point, the seed at index `length - 1`, then
    `ema = prev + factor * (value - prev)`."""
    out: list[float | None] = [None] * len(values)
    if length < 1 or len(values) < length:
        return out
    factor = 2.0 / (length + 1)
    current = sum(values[:length]) / length
    out[length - 1] = current
    for i in range(length, len(values)):
        current += factor * (values[i] - current)
        out[i] = current
    return out


def derive(rows: Sequence[DayCounts], metric: str) -> list[tuple[date, float]]:
    """The `(day, value)` series of `metric` from count rows (ascending days). Days where the
    metric has no denominator are left out. Raises `ValueError` for an unknown metric.

    ABOVE20/50/200 are percentages of `n20/50/200`; HIGHS, LOWS and NHNL (highs - lows) need
    `n52 > 0`; ADV, DEC and NETADV (adv - dec) are counts; ADLINE is the running sum of
    NETADV over `rows`; MCO is `ema19 - ema39` of `ratio_adjusted_net`, from the 39th row."""
    if metric in ("ABOVE20", "ABOVE50", "ABOVE200"):
        n = int(metric.removeprefix("ABOVE"))
        return [
            (r.day, 100.0 * getattr(r, f"above{n}") / getattr(r, f"n{n}"))
            for r in rows
            if getattr(r, f"n{n}") > 0
        ]
    if metric in ("HIGHS", "LOWS", "NHNL"):
        return [(r.day, _high_low(r, metric)) for r in rows if r.n52 > 0]
    if metric == "ADV":
        return [(r.day, float(r.adv)) for r in rows]
    if metric == "DEC":
        return [(r.day, float(r.dec)) for r in rows]
    if metric == "NETADV":
        return [(r.day, float(r.adv - r.dec)) for r in rows]
    if metric == "ADLINE":
        total = 0
        line: list[tuple[date, float]] = []
        for r in rows:
            total += r.adv - r.dec
            line.append((r.day, float(total)))
        return line
    if metric == "MCO":
        ratios = [ratio_adjusted_net(r) for r in rows]
        fast, slow = ema(ratios, MCO_FAST), ema(ratios, MCO_SLOW)
        return [
            (r.day, f - s)
            for r, f, s in zip(rows, fast, slow, strict=True)
            if f is not None and s is not None
        ]
    raise ValueError(f"unknown breadth metric {metric!r}")
