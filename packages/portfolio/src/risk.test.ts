import { describe, expect, it } from 'vitest';
import {
  closesSince,
  correlationMatrix,
  monthsBefore,
  pearson,
  periodicReturns,
  periodsPerYear,
  riskStats,
  type CumPoint,
} from './risk';

const DAY = 86_400;
const T0 = 1_700_000_000 - (1_700_000_000 % DAY);

/** Cumulative pct points from periodic returns (fractions), one per calendar day. */
function cum(rs: number[], step = 1, bench?: number[]): CumPoint[] {
  const out: CumPoint[] = [{ t: T0, twr: 0, ...(bench ? { benchmark: 0 } : {}) }];
  let g = 1;
  let h = 1;
  rs.forEach((r, i) => {
    g *= 1 + r;
    const p: CumPoint = { t: T0 + (i + 1) * step * DAY, twr: (g - 1) * 100 };
    if (bench) {
      h *= 1 + bench[i]!;
      p.benchmark = (h - 1) * 100;
    }
    out.push(p);
  });
  return out;
}

// Alternating +1 % / -1 %: mean 0, sample sd = 0.01 * sqrt(n / (n - 1)).
const alt = (n: number) => Array.from({ length: n }, (_, i) => (i % 2 === 0 ? 0.01 : -0.01));

describe('periodicReturns', () => {
  it('uses growth-factor ratios, not pct differences', () => {
    const r = periodicReturns([
      { t: 0, twr: 100 },
      { t: DAY, twr: 150 },
    ]);
    expect(r[0]!.p).toBeCloseTo(0.25, 12);
  });

  it('skips non-increasing times and wiped-out growth', () => {
    expect(
      periodicReturns([
        { t: 0, twr: 0 },
        { t: 0, twr: 5 },
        { t: DAY, twr: -100 },
      ]),
    ).toEqual([]);
  });
});

describe('periodsPerYear', () => {
  it('is about 365 for calendar days and about 252 for trading days', () => {
    expect(periodsPerYear(cum(alt(100)).map((p) => p.t))).toBeCloseTo(365.25, 6);
    // 5 of every 7 days: 5 returns per week.
    const ts: number[] = [];
    for (let w = 0; w < 52; w++) for (let d = 0; d < 5; d++) ts.push(T0 + (w * 7 + d) * DAY);
    expect(periodsPerYear(ts)).toBeGreaterThan(250);
    expect(periodsPerYear(ts)).toBeLessThan(265);
  });
  it('is 0 for fewer than two points', () => {
    expect(periodsPerYear([T0])).toBe(0);
  });
});

describe('riskStats', () => {
  it('volatility is the annualised sample stdev', () => {
    const n = 40;
    const s = riskStats(cum(alt(n)));
    const sd = 0.01 * Math.sqrt(n / (n - 1));
    expect(s.returns).toBe(n);
    expect(s.volatilityPct).toBeCloseTo(sd * Math.sqrt(365.25) * 100, 6);
    expect(s.sharpe).toBeCloseTo(0, 9);
  });

  it('Sharpe and Sortino from hand-computed values', () => {
    // 20 returns: ten +2 %, ten 0 %. mean 1 %, sd = sqrt(sum(dev^2)/19) = sqrt(20*0.0001/19).
    const rs = [...Array(10).fill(0.02), ...Array(10).fill(0)];
    const s = riskStats(cum(rs));
    const sd = Math.sqrt((20 * 0.0001) / 19);
    const ppy = 365.25;
    expect(s.sharpe).toBeCloseTo((0.01 / sd) * Math.sqrt(ppy), 6);
    // Nothing below rf = 0: no downside, no Sortino.
    expect(s.sortino).toBeNull();
  });

  it('Sortino uses below-rf shortfalls over all periods', () => {
    // ten +1 %, ten -1 %: downside dev = sqrt(10 * 0.0001 / 20), mean 0.
    const s = riskStats(cum(alt(20)));
    expect(s.sortino).toBeCloseTo(0, 9);
    // Positive mean: ten +3 %, ten -1 % => mean 1 %, downside sqrt(10*0.0001/20).
    const rs = [...Array(10).fill(0.03), ...Array(10).fill(-0.01)];
    const s2 = riskStats(cum(rs));
    const dd = Math.sqrt((10 * 0.0001) / 20);
    expect(s2.sortino).toBeCloseTo((0.01 / dd) * Math.sqrt(365.25), 6);
  });

  it('risk-free rate is annual and spread over the periods', () => {
    const rs = [...Array(10).fill(0.03), ...Array(10).fill(-0.01)];
    const pts = cum(rs);
    const a = riskStats(pts, 0);
    const b = riskStats(pts, 5);
    const sd = Math.sqrt(rs.reduce((acc, x) => acc + (x - 0.01) ** 2, 0) / 19);
    const rf = 0.05 / 365.25;
    expect(b.sharpe).toBeCloseTo(((0.01 - rf) / sd) * Math.sqrt(365.25), 6);
    expect(b.sharpe!).toBeLessThan(a.sharpe!);
  });

  it('beta is cov / var of the benchmark on paired days', () => {
    const bench = alt(30).map((x, i) => x * (1 + (i % 3) * 0.1));
    const s = riskStats(
      cum(
        bench.map((x) => 2 * x),
        1,
        bench,
      ),
    );
    expect(s.beta).toBeCloseTo(2, 9);
    const neg = riskStats(
      cum(
        bench.map((x) => -0.5 * x),
        1,
        bench,
      ),
    );
    expect(neg.beta).toBeCloseTo(-0.5, 9);
  });

  it('beta is null without a benchmark or with a flat one', () => {
    expect(riskStats(cum(alt(30))).beta).toBeNull();
    expect(riskStats(cum(alt(30), 1, Array(30).fill(0))).beta).toBeNull();
  });

  it('constant series has no volatility, Sharpe or Sortino', () => {
    const s = riskStats(cum(Array(30).fill(0)));
    expect(s.volatilityPct).toBeNull();
    expect(s.sharpe).toBeNull();
    expect(s.sortino).toBeNull();
    expect(s.returns).toBe(30);
  });

  it('needs at least 20 returns', () => {
    const s = riskStats(cum(alt(19)));
    expect(s.returns).toBe(19);
    expect(s.volatilityPct).toBeNull();
    expect(s.beta).toBeNull();
    expect(riskStats(cum(alt(20))).volatilityPct).not.toBeNull();
  });

  it('scales with the observed periods per year', () => {
    // The same returns every 3 days annualise with a smaller factor than daily ones.
    const daily = riskStats(cum(alt(40), 1));
    const sparse = riskStats(cum(alt(40), 3));
    expect(sparse.periodsPerYear).toBeCloseTo(365.25 / 3, 6);
    expect(sparse.volatilityPct! / daily.volatilityPct!).toBeCloseTo(Math.sqrt(1 / 3), 6);
  });

  it('beta ignores days without a benchmark value', () => {
    const bench = alt(30).map((x, i) => x * (1 + (i % 3) * 0.1));
    const pts = cum(
      bench.map((x) => 2 * x),
      1,
      bench,
    );
    // Dropping benchmark from one point removes its two adjacent returns from the pairs.
    delete pts[10]!.benchmark;
    expect(riskStats(pts).beta).toBeCloseTo(2, 9);
  });
});

describe('pearson', () => {
  it('is +1 and -1 for perfectly (anti)correlated series', () => {
    expect(pearson([1, 2, 3, 4], [2, 4, 6, 8])).toBeCloseTo(1, 12);
    expect(pearson([1, 2, 3, 4], [8, 6, 4, 2])).toBeCloseTo(-1, 12);
  });
  it('hand value', () => {
    // x = 1,2,3  y = 1,3,2: sxy = 1, sxx = 2, syy = 2 -> 0.5.
    expect(pearson([1, 2, 3], [1, 3, 2])).toBeCloseTo(0.5, 12);
  });
  it('is null for a constant side or one pair', () => {
    expect(pearson([1, 1, 1], [1, 2, 3])).toBeNull();
    expect(pearson([1], [1])).toBeNull();
  });
});

/** Daily closes from returns, ascending from T0. */
function closesOf(rs: number[], start = 0, base = 100) {
  let c = base;
  const out = [{ t: T0 + start * DAY, c }];
  rs.forEach((r, i) => {
    c *= 1 + r;
    out.push({ t: T0 + (start + i + 1) * DAY, c });
  });
  return out;
}

describe('correlationMatrix', () => {
  const base = Array.from({ length: 40 }, (_, i) => ((i * 7) % 11) / 100 - 0.05);

  it('identical, scaled and inverted series give +1 / -1 and a unit diagonal', () => {
    const closes = {
      A: closesOf(base),
      B: closesOf(base, 0, 50),
      C: closesOf(base.map((x) => -x)),
    };
    const r = correlationMatrix(['A', 'B', 'C'], closes);
    expect(r.matrix[0]![0]).toBe(1);
    expect(r.matrix[0]![1]).toBeCloseTo(1, 9);
    expect(r.matrix[1]![0]).toBeCloseTo(1, 9);
    // Inverse returns are not exactly -1 on simple returns of different compounding, but near.
    expect(r.matrix[0]![2]!).toBeLessThan(-0.99);
    expect(r.average).toBeCloseTo((1 + r.matrix[0]![2]! + r.matrix[1]![2]!) / 3, 9);
  });

  it('pairs only the days both symbols have a return on', () => {
    const a = closesOf(base);
    const b = closesOf(base.slice(10), 10); // starts ten days later
    const r = correlationMatrix(['A', 'B'], { A: a, B: b });
    expect(r.matrix[0]![1]).toBeCloseTo(1, 9);
  });

  it('is null with fewer than 20 shared returns, or a missing or constant series', () => {
    const r = correlationMatrix(['A', 'B', 'C', 'D'], {
      A: closesOf(base),
      B: closesOf(base.slice(0, 15)),
      C: closesOf(Array(40).fill(0)),
    });
    expect(r.matrix[0]![1]).toBeNull();
    expect(r.matrix[0]![2]).toBeNull();
    expect(r.matrix[0]![3]).toBeNull();
    expect(r.matrix[3]![3]).toBeNull();
    expect(r.average).toBeNull();
  });
});

describe('correlationMatrix alignment', () => {
  // A 7-day series; the "equity" shares its closes on weekdays only (and skips a holiday).
  const rs = Array.from({ length: 80 }, (_, i) => (((i * 13) % 17) - 8) / 200);
  const crypto = closesOf(rs);
  const dow = (t: number) => (Math.floor(t / DAY) + 4) % 7; // epoch day 0 was a Thursday
  const weekdays = crypto.filter((c) => dow(c.t) >= 1 && dow(c.t) <= 5);

  it('pairs Friday-to-Monday with Friday-to-Monday across a weekend gap', () => {
    const r = correlationMatrix(['EQ', 'BTC'], { EQ: weekdays, BTC: crypto });
    // Keyed by return day, Monday's 3-day equity move would pair with a 1-day crypto move.
    expect(r.matrix[0]![1]).toBeCloseTo(1, 9);
  });

  it('copes with a holiday gap in one series', () => {
    const holiday = weekdays.filter((_, i) => i !== 17);
    const r = correlationMatrix(['EQ', 'BTC'], { EQ: holiday, BTC: crypto });
    expect(r.matrix[0]![1]).toBeCloseTo(1, 9);
  });

  it('keys days by the session day, not the raw timestamp', () => {
    // Stamped 23:00 UTC the evening before, as London sessions are in summer.
    const early = weekdays.map((c) => ({ t: c.t - 3600, c: c.c }));
    const r = correlationMatrix(['EQ', 'BTC'], { EQ: early, BTC: crypto });
    expect(r.matrix[0]![1]).toBeCloseTo(1, 9);
  });
});

describe('lookback helpers', () => {
  it('monthsBefore clamps the day of month', () => {
    expect(monthsBefore(Date.UTC(2026, 2, 31) / 1000, 1)).toBe(Date.UTC(2026, 1, 28) / 1000);
    expect(monthsBefore(Date.UTC(2024, 2, 31) / 1000, 1)).toBe(Date.UTC(2024, 1, 29) / 1000);
    expect(monthsBefore(Date.UTC(2026, 0, 31) / 1000, 3)).toBe(Date.UTC(2025, 9, 31) / 1000);
    expect(monthsBefore(Date.UTC(2026, 0, 15) / 1000, 12)).toBe(Date.UTC(2025, 0, 15) / 1000);
  });
  it('monthsBefore counts calendar months', () => {
    const last = Date.UTC(2026, 5, 15) / 1000;
    expect(monthsBefore(last, 3)).toBe(Date.UTC(2026, 2, 15) / 1000);
    expect(monthsBefore(last, 12)).toBe(Date.UTC(2025, 5, 15) / 1000);
  });
  it('closesSince keeps the close before the start', () => {
    const cs = closesOf(Array(9).fill(0.01));
    const since = T0 + 5 * DAY;
    const out = closesSince(cs, since);
    expect(out[0]!.t).toBe(T0 + 4 * DAY);
    expect(out).toHaveLength(6);
    expect(closesSince(cs, T0 + 99 * DAY)).toEqual([]);
  });
});
