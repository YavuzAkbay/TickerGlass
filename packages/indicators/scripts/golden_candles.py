"""Golden cases for the candlestick indicators (roadmap A3): `candle-patterns` and `candle-signal`.

Independent re-implementation of the rules in docs/design/candle-patterns.md, written
from the spec text (index arithmetic on plain arrays), not ported from
src/builtins/candle-core.ts. Every pattern is a function of the bar index and the inputs.

Series: `bars-candles.csv` (seeded random walk that interleaves canonical candle motifs
after a six-bar run in the direction the pattern needs, so every pattern fires many
times; `cases()` asserts that) and the default hourly series (plain random walk, few
patterns). Output of a shape: 1.0 where the pattern is marked, NaN elsewhere; of the
signal: bullish count / minus bearish count, 0 (never NaN) elsewhere.
"""

from __future__ import annotations

import numpy as np

from golden_common import HOURLY, NAN, Bars, Case, Cases, nans

# (id, bias, candles in the pattern, trend context before the first candle)
PATTERNS = [
    ("doji", 0, 1, None),
    ("dragonflyDoji", 1, 1, None),
    ("gravestoneDoji", -1, 1, None),
    ("hammer", 1, 1, "down"),
    ("hangingMan", -1, 1, "up"),
    ("invertedHammer", 1, 1, "down"),
    ("shootingStar", -1, 1, "up"),
    ("bullishMarubozu", 1, 1, None),
    ("bearishMarubozu", -1, 1, None),
    ("bullishEngulfing", 1, 2, "down"),
    ("bearishEngulfing", -1, 2, "up"),
    ("bullishHarami", 1, 2, "down"),
    ("bearishHarami", -1, 2, "up"),
    ("piercingLine", 1, 2, "down"),
    ("darkCloudCover", -1, 2, "up"),
    ("tweezerBottom", 1, 2, "down"),
    ("tweezerTop", -1, 2, "up"),
    ("morningStar", 1, 3, "down"),
    ("eveningStar", -1, 3, "up"),
    ("threeWhiteSoldiers", 1, 3, "down"),
    ("threeBlackCrows", -1, 3, "up"),
]
IDS = [p[0] for p in PATTERNS]
DEFAULT_INPUTS = {"trendBars": 5, "avgBars": 14, "dojiBody": 0.1}


def candle_outputs(bars: Bars, trend_bars=5, avg_bars=14, doji_body=0.1, off=()):
    """({pattern id: 1.0/NaN array}, bullish count, bearish minus-count) for the inputs."""
    o, h, l, c = bars.open, bars.high, bars.low, bars.close
    n = bars.n

    def rng(j):
        return h[j] - l[j]

    def body(j):
        return abs(c[j] - o[j])

    def upper(j):
        return h[j] - max(o[j], c[j])

    def lower(j):
        return min(o[j], c[j]) - l[j]

    def is_bull(j):
        return c[j] > o[j]

    def is_bear(j):
        return c[j] < o[j]

    def mean(f, first):
        total = 0.0
        for j in range(first - avg_bars, first):
            total += f(j)
        return total / avg_bars

    def is_doji(j):
        return body(j) <= doji_body * rng(j)

    def hammer_shape(j):
        return lower(j) >= 2 * body(j) and upper(j) <= 0.1 * rng(j) and body(j) > 0 and not is_doji(j)

    def inverted_shape(j):
        return upper(j) >= 2 * body(j) and lower(j) <= 0.1 * rng(j) and body(j) > 0 and not is_doji(j)

    def trend_is(first, kind):
        j = first - 1
        if kind == "down":
            return c[j] < c[j - trend_bars]
        return c[j] > c[j - trend_bars]

    def rules(i, ab, ar):
        """Patterns ending at bar i (enough history and no zero range already checked)."""
        out = set()
        long_ = lambda j: body(j) >= ab
        small = lambda j: body(j) < ab
        # one candle
        if is_doji(i):
            out.add("doji")
            if upper(i) <= 0.1 * rng(i) and lower(i) >= 0.6 * rng(i):
                out.add("dragonflyDoji")
            if lower(i) <= 0.1 * rng(i) and upper(i) >= 0.6 * rng(i):
                out.add("gravestoneDoji")
        if hammer_shape(i):
            out.add("hammer")
            out.add("hangingMan")
        if inverted_shape(i):
            out.add("invertedHammer")
            out.add("shootingStar")
        if body(i) >= 0.95 * rng(i) and body(i) >= ab:
            if is_bull(i):
                out.add("bullishMarubozu")
            elif is_bear(i):
                out.add("bearishMarubozu")
        # two candles
        if i >= 1 and rng(i - 1) > 0:
            p = i - 1
            if is_bear(p) and is_bull(i) and o[i] <= c[p] and c[i] >= o[p] and body(i) > body(p):
                out.add("bullishEngulfing")
            if is_bull(p) and is_bear(i) and o[i] >= c[p] and c[i] <= o[p] and body(i) > body(p):
                out.add("bearishEngulfing")
            if is_bear(p) and long_(p) and is_bull(i) and body(i) < body(p):
                if c[p] <= o[i] <= o[p] and c[p] <= c[i] <= o[p]:
                    out.add("bullishHarami")
            if is_bull(p) and long_(p) and is_bear(i) and body(i) < body(p):
                if o[p] <= o[i] <= c[p] and o[p] <= c[i] <= c[p]:
                    out.add("bearishHarami")
            if is_bear(p) and long_(p) and is_bull(i):
                if o[i] < c[p] and c[i] > (o[p] + c[p]) / 2 and c[i] < o[p]:
                    out.add("piercingLine")
            if is_bull(p) and long_(p) and is_bear(i):
                if o[i] > c[p] and c[i] < (o[p] + c[p]) / 2 and c[i] > o[p]:
                    out.add("darkCloudCover")
            if is_bear(p) and is_bull(i) and abs(l[i] - l[p]) <= 0.1 * ar:
                out.add("tweezerBottom")
            if is_bull(p) and is_bear(i) and abs(h[i] - h[p]) <= 0.1 * ar:
                out.add("tweezerTop")
        # three candles
        if i >= 2 and rng(i - 1) > 0 and rng(i - 2) > 0:
            a, b = i - 2, i - 1
            if is_bear(a) and long_(a) and small(b) and max(o[b], c[b]) < c[a]:
                if is_bull(i) and c[i] > (o[a] + c[a]) / 2:
                    out.add("morningStar")
            if is_bull(a) and long_(a) and small(b) and min(o[b], c[b]) > c[a]:
                if is_bear(i) and c[i] < (o[a] + c[a]) / 2:
                    out.add("eveningStar")
            trio = (a, b, i)
            if all(is_bull(j) and long_(j) and upper(j) <= 0.3 * body(j) for j in trio):
                if all(c[y] > c[x] and o[x] <= o[y] <= c[x] for x, y in ((a, b), (b, i))):
                    out.add("threeWhiteSoldiers")
            if all(is_bear(j) and long_(j) and lower(j) <= 0.3 * body(j) for j in trio):
                if all(c[y] < c[x] and c[x] <= o[y] <= o[x] for x, y in ((a, b), (b, i))):
                    out.add("threeBlackCrows")
        return out

    marks = {pid: nans(n) for pid in IDS}
    bullish = np.zeros(n)
    bearish = np.zeros(n)
    for i in range(n):
        found = set()
        # Candidate patterns by length; each needs avg_bars bars before its first candle,
        # trend_bars + 1 for a trend context, and no zero-range candle.
        by_length = {}
        for k in (1, 2, 3):
            first = i - (k - 1)
            if first < avg_bars:
                continue
            if any(rng(j) <= 0 for j in range(first, i + 1)):
                continue
            by_length[k] = (mean(body, first), mean(rng, first))
        for k, (ab, ar) in by_length.items():
            for pid in rules(i, ab, ar):
                pat = next(p for p in PATTERNS if p[0] == pid)
                if pat[2] != k:
                    continue
                first = i - (k - 1)
                if pat[3] is not None:
                    if first - 1 - trend_bars < 0 or not trend_is(first, pat[3]):
                        continue
                found.add(pid)
        for pid in found:
            if pid in off:
                continue
            marks[pid][i] = 1.0
            bias = next(p[1] for p in PATTERNS if p[0] == pid)
            if bias > 0:
                bullish[i] += 1
            elif bias < 0:
                bearish[i] -= 1
    return marks, bullish, bearish


# ------------------------------------------------------------------ bars


def motif_bars(rng, kind, p):
    """Rows (o, h, l, c) of one canonical candle pattern starting at price p. Sizes are in
    units of ~1 (the typical body of the run before it)."""
    u = rng.uniform
    if kind == "doji":
        return [(p, p + u(0.6, 1.2), p - u(0.6, 1.2), p + u(-0.05, 0.05))]
    if kind == "dragonfly":
        return [(p, p + 0.02, p - u(1.0, 2.0), p + 0.01)]
    if kind == "gravestone":
        return [(p, p + u(1.0, 2.0), p - 0.02, p - 0.01)]
    if kind == "hammer":
        b = u(0.3, 0.6)
        return [(p, p + b + 0.03, p - u(2.2, 3.0) * b, p + b)]
    if kind == "inverted":
        b = u(0.3, 0.6)
        return [(p, p + b + u(2.2, 3.0) * b, p - 0.03, p + b)]
    if kind == "bull_maru":
        b = u(1.4, 2.4)
        return [(p, p + b, p, p + b)]
    if kind == "bear_maru":
        b = u(1.4, 2.4)
        return [(p, p, p - b, p - b)]
    if kind == "bull_engulf":
        return [(p, p + 0.2, p - 1.1, p - 1.0), (p - 1.1, p + 1.4, p - 1.2, p + 1.3)]
    if kind == "bear_engulf":
        return [(p, p + 1.1, p - 0.2, p + 1.0), (p + 1.1, p + 1.2, p - 1.4, p - 1.3)]
    if kind == "bull_harami":
        return [(p, p + 0.2, p - 2.2, p - 2.0), (p - 1.5, p - 0.4, p - 1.6, p - 0.6)]
    if kind == "bear_harami":
        return [(p, p + 2.2, p - 0.2, p + 2.0), (p + 1.5, p + 1.6, p + 0.4, p + 0.6)]
    if kind == "piercing":
        return [(p, p + 0.2, p - 2.2, p - 2.0), (p - 2.8, p - 0.7, p - 2.9, p - 0.8)]
    if kind == "dark_cloud":
        return [(p, p + 2.2, p - 0.2, p + 2.0), (p + 2.8, p + 2.9, p + 0.7, p + 0.8)]
    if kind == "tweezer_bottom":
        return [(p, p + 0.2, p - 1.5, p - 1.2), (p - 1.2, p - 0.2, p - 1.5 + u(-0.1, 0.1), p - 0.4)]
    if kind == "tweezer_top":
        return [(p, p + 1.5, p - 0.2, p + 1.2), (p + 1.2, p + 1.5 + u(-0.1, 0.1), p + 0.2, p + 0.4)]
    if kind == "morning_star":
        return [(p, p + 0.2, p - 2.2, p - 2.0), (p - 2.6, p - 2.3, p - 3.0, p - 2.5), (p - 2.4, p - 0.2, p - 2.5, p - 0.5)]
    if kind == "evening_star":
        return [(p, p + 2.2, p - 0.2, p + 2.0), (p + 2.6, p + 3.0, p + 2.3, p + 2.5), (p + 2.4, p + 2.5, p + 0.2, p + 0.5)]
    if kind == "soldiers":
        return [(p, p + 2.1, p - 0.1, p + 2.0), (p + 1.0, p + 3.6, p + 0.9, p + 3.5), (p + 2.5, p + 5.1, p + 2.4, p + 5.0)]
    if kind == "crows":
        return [(p, p + 0.1, p - 2.1, p - 2.0), (p - 1.0, p - 0.9, p - 3.6, p - 3.5), (p - 2.5, p - 2.4, p - 5.1, p - 5.0)]
    raise ValueError(kind)


MOTIF_TREND = {
    "doji": None, "dragonfly": None, "gravestone": None, "bull_maru": None, "bear_maru": None,
    "hammer": "down", "inverted": "down", "bull_engulf": "down", "bull_harami": "down", "piercing": "down",
    "tweezer_bottom": "down", "morning_star": "down", "soldiers": "down",
    "bear_engulf": "up", "bear_harami": "up", "dark_cloud": "up", "tweezer_top": "up",
    "evening_star": "up", "crows": "up",
}  # fmt: skip


def candle_series(file, n, seed):
    rng = np.random.default_rng(seed)
    rows = []
    p = 100.0
    kinds = sorted(MOTIF_TREND)

    def walk(direction, count):
        nonlocal p
        for _ in range(count):
            drift = {"down": -0.7, "up": 0.7, None: 0.0}[direction]
            o = p
            c = o + drift + rng.normal(0, 0.5)
            hi = max(o, c) + rng.exponential(0.3)
            lo = min(o, c) - rng.exponential(0.3)
            rows.append((o, hi, lo, c))
            p = c

    while len(rows) < n:
        if rng.random() < 0.5:
            walk(None if rng.random() < 0.5 else ("down" if rng.random() < 0.5 else "up"), int(rng.integers(3, 9)))
            continue
        kind = kinds[int(rng.integers(len(kinds)))]
        walk(MOTIF_TREND[kind] or ("down" if rng.random() < 0.5 else "up"), 7)
        for r in motif_bars(rng, kind, p):
            rows.append(r)
            p = r[3]
    rows = np.round(np.array(rows[:n]), 4)
    return Bars(
        file,
        1_700_000_000 + 900 * np.arange(n, dtype=np.float64),
        rows[:, 0],
        rows[:, 1],
        rows[:, 2],
        rows[:, 3],
        np.full(n, 1000.0),
    )


CANDLES = candle_series("bars-candles.csv", 1500, 11)


def _case(out: Cases, kind, name, inputs, bars):
    off = [k for k, v in inputs.items() if v is False]
    params = {
        "trend_bars": inputs.get("trendBars", 5),
        "avg_bars": inputs.get("avgBars", 14),
        "doji_body": inputs.get("dojiBody", 0.1),
        "off": off,
    }
    marks, bullish, bearish = candle_outputs(bars, **params)
    outputs = marks if kind == "candle-patterns" else {"bullish": bullish, "bearish": bearish}
    out.add(name, inputs, "numpy", outputs, bars=bars)
    return marks, bullish, bearish


def cases() -> list[Case]:
    out = Cases()
    marks, bullish, bearish = _case(out, "candle-patterns", "candle-patterns", {}, CANDLES)
    counts = {pid: int(np.sum(~np.isnan(m))) for pid, m in marks.items()}
    missing = [pid for pid, k in counts.items() if k < 3]
    assert not missing, f"golden bars: patterns that fire fewer than 3 times: {missing} ({counts})"
    assert bullish.max() >= 2 and bearish.min() <= -2, "golden bars: no bar with two patterns on a side"
    custom = {
        "trendBars": 3,
        "avgBars": 8,
        "dojiBody": 0.05,
        "hammer": False,
        "bullishEngulfing": False,
        "threeBlackCrows": False,
    }
    _case(out, "candle-patterns", "candle-patterns-custom", custom, CANDLES)
    _case(out, "candle-patterns", "candle-patterns-hourly", {}, HOURLY)
    _case(out, "candle-signal", "candle-signal", {}, CANDLES)
    _case(
        out,
        "candle-signal",
        "candle-signal-custom",
        {"trendBars": 10, "avgBars": 20, "dojiBody": 0.2, "bearishMarubozu": False, "doji": False},
        CANDLES,
    )
    _case(out, "candle-signal", "candle-signal-hourly", {}, HOURLY)
    return out.items
