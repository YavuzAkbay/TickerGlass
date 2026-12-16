"""Breadth maths (services/breadth/compute.py): counts per day and derived metrics."""

from datetime import date, timedelta

import pytest

from tickerglass_api.services.breadth.compute import (
    DayCounts,
    SymbolSeries,
    compute_counts,
    counts_from_flags,
    derive,
    ema,
    ratio_adjusted_net,
    symbol_flags,
)

D0 = date(2025, 1, 6)


def days(n: int, start: date = D0) -> list[date]:
    return [start + timedelta(days=i) for i in range(n)]


def series(closes: list[float], start: date = D0) -> SymbolSeries:
    return SymbolSeries(days=days(len(closes), start), close=closes)


def row(day: date = D0, **kw: int) -> DayCounts:
    base = dict.fromkeys(
        (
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
        ),
        0,
    )
    return DayCounts(day=day, **{**base, **kw})


# ------------------------------------------------------------------ advancers


def test_advancers_decliners_unchanged_per_day() -> None:
    data = {
        "UP": series([10, 11, 12]),
        "DOWN": series([10, 9, 9]),
        "FLAT": series([10, 10, 11]),
    }
    out = compute_counts(data, 3)
    # The first bar has no previous one: no row.
    assert [r.day for r in out] == days(3)[1:]
    first, second = out
    assert (first.members, first.adv, first.dec, first.unch) == (3, 1, 1, 1)
    assert (second.members, second.adv, second.dec, second.unch) == (3, 2, 0, 1)
    assert all(r.adv + r.dec + r.unch == r.members for r in out)


def test_a_symbol_counts_only_on_days_it_has_a_bar() -> None:
    data = {
        "A": series([1, 2, 3, 4]),
        "LATE": series([5, 4], start=D0 + timedelta(days=2)),
    }
    out = compute_counts(data, 2)
    assert [(r.day, r.members, r.adv, r.dec) for r in out] == [
        (D0 + timedelta(days=1), 1, 1, 0),
        (D0 + timedelta(days=2), 1, 1, 0),
        (D0 + timedelta(days=3), 2, 1, 1),
    ]


def test_non_finite_closes_are_dropped() -> None:
    data = {"A": series([1, float("nan"), 2, 3])}
    out = compute_counts(data, 1)
    # NaN removed: 1 -> 2 -> 3, the second row is the third calendar day.
    assert [(r.day, r.adv) for r in out] == [(days(4)[2], 1), (days(4)[3], 1)]


def test_empty_inputs() -> None:
    assert compute_counts({}, 10) == []
    assert compute_counts({"A": series([1])}, 1) == []
    assert compute_counts({"A": series([1, 2])}, 0) == []


# ------------------------------------------------------------------ SMAs


def test_sma_counts_use_their_own_denominators() -> None:
    # 60 bars: A rises (above every SMA), B falls (below), C has only 30 bars.
    up = [100 + i for i in range(60)]
    down = [200 - i for i in range(60)]
    short = [50.0 + i for i in range(30)]
    data = {
        "A": series(up),
        "B": series(down),
        "C": SymbolSeries(days=days(60)[30:], close=short),
    }
    out = {r.day: r for r in compute_counts(data, 3)}
    day = days(60)[29]  # A, B have 30 bars; C does not exist yet
    assert (out[day].n20, out[day].n50) == (2, 0)
    assert out[day].above20 == 1  # A above its 20-day average, B below
    last = out[days(60)[59]]
    assert (last.members, last.n20, last.n50, last.n200) == (3, 3, 2, 0)
    assert (last.above20, last.above50, last.above200) == (2, 1, 0)


def test_sma_includes_the_day_and_needs_strictly_above() -> None:
    flat = series([10.0] * 25)
    out = compute_counts({"A": flat}, 1)
    last = out[-1]
    # Close equals the 20-day average: not above.
    assert (last.n20, last.above20) == (1, 0)
    # Exactly 20 bars: the 20th bar is the first with a 20-day average.
    first_with = next(r for r in out if r.n20)
    assert first_with.day == days(25)[19]
    # SMA(20) of 1..19 then 100: average 14.5 -> above.
    spike = series([float(i) for i in range(1, 20)] + [100.0])
    assert compute_counts({"A": spike}, 1)[-1].above20 == 1


# ------------------------------------------------------------------ 52-week extremes


def test_new_highs_and_lows_need_252_prior_bars() -> None:
    n = 260
    rising = [100.0 + i for i in range(n)]
    falling = [500.0 - i for i in range(n)]
    out = {r.day: r for r in compute_counts({"U": series(rising), "D": series(falling)}, 2)}
    day = days(n)
    # 251 prior bars: not eligible.
    assert out[day[251]].n52 == 0
    # 252 prior bars (index 252): eligible and a new high / low.
    at = out[day[252]]
    assert (at.n52, at.highs, at.lows) == (2, 1, 1)
    assert out[day[n - 1]].highs == 1 and out[day[n - 1]].lows == 1


def test_a_new_high_is_close_based_and_strict() -> None:
    n = 255
    closes = [100.0] * n
    closes[253] = 100.0  # equal to the prior maximum: not a high
    closes[254] = 101.0
    out = {r.day: r for r in compute_counts({"A": series(closes)}, 1)}
    day = days(n)
    assert (out[day[253]].highs, out[day[253]].lows) == (0, 0)
    assert out[day[254]].highs == 1


# ------------------------------------------------------------------ coverage


def test_days_with_less_than_half_the_members_are_skipped() -> None:
    data = {
        "A": series([1, 2, 3, 4]),
        "B": series([1, 2, 3, 4]),
        "C": series([1, 2], start=D0 + timedelta(days=2)),
    }
    # Universe of 4: two with data are exactly half (kept) ...
    assert len(compute_counts(data, 4)) == 3
    # ... one short of half is not.
    assert [r.day for r in compute_counts(data, 5)] == [days(4)[3]]
    # Nothing is left when no day reaches half.
    assert compute_counts(data, 100) == []


# ------------------------------------------------------------------ derived metrics


def test_percent_above_skips_days_without_a_denominator() -> None:
    rows = [row(D0, n50=0), row(D0 + timedelta(days=1), n50=4, above50=1)]
    assert derive(rows, "ABOVE50") == [(D0 + timedelta(days=1), 25.0)]
    assert derive(rows, "ABOVE20") == []
    full = [row(above20=3, n20=4, above200=2, n200=2)]
    assert derive(full, "ABOVE20") == [(D0, 75.0)]
    assert derive(full, "ABOVE200") == [(D0, 100.0)]


def test_highs_lows_and_net_need_the_52_week_denominator() -> None:
    d1 = D0 + timedelta(days=1)
    rows = [row(D0, highs=5, lows=2), row(d1, highs=5, lows=2, n52=100)]
    assert derive(rows, "HIGHS") == [(d1, 5.0)]
    assert derive(rows, "LOWS") == [(d1, 2.0)]
    assert derive(rows, "NHNL") == [(d1, 3.0)]


def test_advance_decline_metrics() -> None:
    rows = [
        row(D0, adv=300, dec=100),
        row(D0 + timedelta(days=1), adv=100, dec=250),
        row(D0 + timedelta(days=2), adv=10, dec=10),
    ]
    assert [v for _, v in derive(rows, "ADV")] == [300, 100, 10]
    assert [v for _, v in derive(rows, "DEC")] == [100, 250, 10]
    assert [v for _, v in derive(rows, "NETADV")] == [200, -150, 0]
    # Cumulative over the rows given.
    assert [v for _, v in derive(rows, "ADLINE")] == [200, 50, 50]
    # A shorter window restarts the line at zero: it is a function of the stored history.
    assert [v for _, v in derive(rows[1:], "ADLINE")] == [-150, -150]


def test_ratio_adjusted_net_advances() -> None:
    assert ratio_adjusted_net(row(adv=300, dec=100)) == 500.0
    assert ratio_adjusted_net(row(adv=100, dec=300)) == -500.0
    assert ratio_adjusted_net(row(adv=0, dec=0, unch=9)) == 0.0
    # Independent of the universe size.
    assert ratio_adjusted_net(row(adv=30, dec=10)) == ratio_adjusted_net(row(adv=300, dec=100))


def test_ema_is_seeded_with_the_simple_average() -> None:
    values = [1.0, 2.0, 3.0, 4.0, 5.0]
    out = ema(values, 3)
    assert out[:2] == [None, None]
    assert out[2] == pytest.approx(2.0)  # mean of the first three
    factor = 2 / 4
    assert out[3] == pytest.approx(2.0 + factor * (4.0 - 2.0))
    assert out[4] == pytest.approx(out[3] + factor * (5.0 - out[3]))  # type: ignore[operator]
    assert ema([1.0, 2.0], 3) == [None, None]
    assert ema([5.0], 1) == [5.0]


def test_mcclellan_oscillator_starts_at_the_39th_row() -> None:
    n = 50
    rows = [row(D0 + timedelta(days=i), adv=300, dec=100) for i in range(n)]
    out = derive(rows, "MCO")
    assert len(out) == n - 38
    assert out[0][0] == rows[38].day
    # A constant input: both averages equal it, so the oscillator is 0.
    assert all(v == pytest.approx(0.0) for _, v in out)
    # A step: the fast average moves faster than the slow one.
    steps = [row(D0 + timedelta(days=i), adv=100, dec=300) for i in range(39)]
    steps += [row(D0 + timedelta(days=39 + i), adv=300, dec=100) for i in range(5)]
    got = derive(steps, "MCO")
    ratios = [ratio_adjusted_net(r) for r in steps]
    fast, slow = ema(ratios, 19), ema(ratios, 39)
    assert got[-1][1] == pytest.approx(fast[-1] - slow[-1])  # type: ignore[operator]
    assert got[-1][1] > got[0][1] == pytest.approx(0.0)
    # Fewer than 39 rows: nothing.
    assert derive(rows[:38], "MCO") == []


def test_unknown_metric() -> None:
    with pytest.raises(ValueError, match="unknown breadth metric"):
        derive([row()], "NOPE")


def test_flags_computed_once_serve_several_universes() -> None:
    data = {"A": series([1, 2, 3, 4]), "B": series([4, 3, 2, 1]), "C": series([1, 1, 2, 2])}
    flags = {k: symbol_flags(v) for k, v in data.items()}
    assert all(f is not None for f in flags.values())
    both = counts_from_flags([flags["A"], flags["B"]], 2)  # type: ignore[list-item]
    assert both == compute_counts({"A": data["A"], "B": data["B"]}, 2)
    assert counts_from_flags([flags["A"], flags["C"]], 2) == compute_counts(
        {"A": data["A"], "C": data["C"]}, 2
    )
    assert symbol_flags(series([1])) is None
    assert counts_from_flags([], 5) == []
