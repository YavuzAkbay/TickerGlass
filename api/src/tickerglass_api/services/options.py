"""Option chain summary: at-the-money implied volatility, the expected move to expiry and
the put/call ratios, plus the per-expiry term structure (docs/options.md). Pure functions of
chains; no I/O."""

import math
from datetime import UTC, date, datetime, time, timedelta
from typing import Any

#: Expiry is taken at 21:00 UTC (the US equity close), so "today" still has some time left.
EXPIRY_UTC = time(21, 0)
#: Fewest days used for the move (0 DTE would otherwise give zero).
MIN_DAYS = 0.25
#: IV below this is a placeholder of a dead quote, not a volatility.
MIN_IV = 0.01


def _valid_iv(contract: dict[str, Any] | None) -> float | None:
    iv = contract.get("iv") if contract else None
    return float(iv) if isinstance(iv, int | float) and iv >= MIN_IV and math.isfinite(iv) else None


def _mid(contract: dict[str, Any] | None) -> float | None:
    """Mid of a live quote, else the last trade."""
    if not contract:
        return None
    bid, ask, last = contract.get("bid"), contract.get("ask"), contract.get("last")
    if isinstance(bid, int | float) and isinstance(ask, int | float) and bid > 0 and ask >= bid:
        return float((bid + ask) / 2)
    return float(last) if isinstance(last, int | float) and last > 0 else None


def _total(rows: list[dict[str, Any]], key: str) -> int:
    return sum(int(r[key]) for r in rows if isinstance(r.get(key), int | float))


def _ratio(puts: int, calls: int) -> float | None:
    return round(puts / calls, 4) if calls > 0 else None


def summarize(chain: dict[str, Any], now: datetime) -> dict[str, Any]:
    """`{daysToExpiry, atmStrike, atmIv, expectedMove, expectedMovePct, upper, lower, straddle,
    putCallVolume, putCallOi}`; fields that cannot be computed are None."""
    calls: list[dict[str, Any]] = chain.get("calls") or []
    puts: list[dict[str, Any]] = chain.get("puts") or []
    spot = chain.get("spot")
    out: dict[str, Any] = {
        "daysToExpiry": None,
        "atmStrike": None,
        "atmIv": None,
        "expectedMove": None,
        "expectedMovePct": None,
        "upper": None,
        "lower": None,
        "straddle": None,
        "putCallVolume": _ratio(_total(puts, "volume"), _total(calls, "volume")),
        "putCallOi": _ratio(_total(puts, "openInterest"), _total(calls, "openInterest")),
    }
    expiry = chain.get("expiry")
    if isinstance(expiry, str):
        end = datetime.combine(date.fromisoformat(expiry), EXPIRY_UTC, tzinfo=UTC)
        out["daysToExpiry"] = round(max((end - now).total_seconds() / 86400, 0.0), 3)
    if not isinstance(spot, int | float) or spot <= 0:
        return out
    strikes = {c["strike"] for c in calls} | {p["strike"] for p in puts}
    if not strikes:
        return out
    atm = min(strikes, key=lambda k: (abs(k - spot), k))
    call = next((c for c in calls if c["strike"] == atm), None)
    put = next((p for p in puts if p["strike"] == atm), None)
    out["atmStrike"] = atm
    ivs = [iv for iv in (_valid_iv(call), _valid_iv(put)) if iv is not None]
    mids = [m for m in (_mid(call), _mid(put)) if m is not None]
    if len(mids) == 2:
        out["straddle"] = round(sum(mids), 4)
    if ivs and out["daysToExpiry"] is not None:
        iv = sum(ivs) / len(ivs)
        days = max(out["daysToExpiry"], MIN_DAYS)
        move = spot * iv * math.sqrt(days / 365)
        out.update(
            atmIv=round(iv, 4),
            expectedMove=round(move, 4),
            expectedMovePct=round(move / spot * 100, 3),
            upper=round(spot + move, 4),
            lower=round(spot - move, 4),
        )
    return out


#: Expiries kept from the near end when a term structure is thinned (the steep part of the cone).
NEAR_KEEP = 4


def _expiry_end(expiry: str) -> datetime | None:
    try:
        return datetime.combine(date.fromisoformat(expiry), EXPIRY_UTC, tzinfo=UTC)
    except ValueError:
        return None


def select_expiries(
    expiries: list[str], now: datetime, horizon_days: float, max_points: int
) -> list[str]:
    """The expiries (ascending) worth fetching for a term structure: not yet expired and ending
    within `horizon_days` of `now`; the nearest future one when none does. More than
    `max_points` are thinned to the `NEAR_KEEP` nearest, the last, and the rest spread evenly
    over the days between them."""
    dated = sorted(
        (end, e) for e in set(expiries) if (end := _expiry_end(e)) is not None and end > now
    )
    if not dated:
        return []
    limit = now + timedelta(days=horizon_days)
    kept = [(end, e) for end, e in dated if end <= limit] or dated[:1]
    if len(kept) <= max_points:
        return [e for _, e in kept]
    head = min(NEAR_KEEP, max_points - 1)
    picked = kept[:head] + kept[-1:]
    middle = kept[head:-1]
    slots = max_points - len(picked)
    lo, hi = kept[head - 1][0], kept[-1][0]
    for i in range(slots):
        target = lo + (hi - lo) * (i + 1) / (slots + 1)
        best = min(middle, key=lambda c: abs((c[0] - target).total_seconds()))
        middle.remove(best)
        picked.append(best)
    return [e for _, e in sorted(picked)]


def term_structure(
    chains: list[dict[str, Any]], now: datetime
) -> tuple[list[dict[str, Any]], list[str]]:
    """`(points, skipped)`: one point `{expiry, t, daysToExpiry, atmIv, expectedMove,
    expectedMovePct, upper, lower}` per chain, ascending by expiry (`t` is the expiry instant in
    unix seconds), and the expiries of chains without a usable ATM IV."""
    points: list[dict[str, Any]] = []
    skipped: list[str] = []
    seen: set[str] = set()
    for chain in chains:
        expiry = chain.get("expiry")
        end = _expiry_end(expiry) if isinstance(expiry, str) else None
        if not isinstance(expiry, str) or end is None or expiry in seen:
            continue
        seen.add(expiry)
        s = summarize(chain, now)
        if s["atmIv"] is None:
            skipped.append(expiry)
            continue
        points.append(
            {
                "expiry": expiry,
                "t": int(end.timestamp()),
                **{
                    k: s[k]
                    for k in (
                        "daysToExpiry",
                        "atmIv",
                        "expectedMove",
                        "expectedMovePct",
                        "upper",
                        "lower",
                    )
                },
            }
        )
    points.sort(key=lambda p: p["expiry"])
    return points, sorted(skipped)
