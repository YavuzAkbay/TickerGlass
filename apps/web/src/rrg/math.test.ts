import { describe, expect, it } from 'vitest';
import {
  alignToBenchmark,
  cleanCloses,
  dayOf,
  isWeekToDate,
  niceTicks,
  axisExtent,
  computeRrg,
  lastOfEachWeek,
  minHistory,
  quadrantOf,
  rollingZ,
  rrgSeries,
  weekOf,
} from './math';

const DAY = 86_400;
// 2026-01-05 is a Monday.
const MON = Date.UTC(2026, 0, 5) / 1000;
const days = (n: number, f: (i: number) => number, skipWeekends = false) => {
  const out: { t: number; c: number }[] = [];
  for (let i = 0; out.length < n; i++) {
    const t = MON + i * DAY;
    if (skipWeekends && (i % 7 === 5 || i % 7 === 6)) continue;
    out.push({ t, c: f(out.length) });
  }
  return out;
};

describe('rollingZ', () => {
  it('is NaN before a full window and z-scores the last value of each window', () => {
    const z = rollingZ([1, 2, 3, 4], 3);
    expect(z.slice(0, 2).every(Number.isNaN)).toBe(true);
    // window [1,2,3]: mean 2, sd sqrt(2/3)
    expect(z[2]).toBeCloseTo(1 / Math.sqrt(2 / 3), 10);
    expect(z[3]).toBeCloseTo(1 / Math.sqrt(2 / 3), 10);
  });
  it('a flat window is 0, not NaN', () => {
    expect(rollingZ([5, 5, 5], 3)[2]).toBe(0);
  });
  it('a gap poisons only the windows that contain it', () => {
    const z = rollingZ([1, NaN, 3, 4, 5], 2);
    expect(Number.isNaN(z[1])).toBe(true);
    expect(Number.isNaN(z[2])).toBe(true);
    expect(Number.isFinite(z[3])).toBe(true);
  });
});

const clean = (d: { t: number; c: number }[]) => cleanCloses(d);

describe('weekly resample', () => {
  it('keeps the last item of each Monday-based week', () => {
    const w = lastOfEachWeek(clean(days(14, (i) => i)));
    expect(w.map((x) => x.c)).toEqual([6, 13]);
    expect(weekOf(MON)).toBe(weekOf(MON + 6 * DAY));
    expect(weekOf(MON + 7 * DAY)).toBe(weekOf(MON) + 1);
  });
  it('a week cut short by a holiday still ends on its last bar', () => {
    const d = days(10, (i) => i, true); // Mon-Fri, Mon-Fri
    expect(lastOfEachWeek(clean(d)).map((x) => x.c)).toEqual([4, 9]);
  });
  it('a late-evening-before stamp buckets on its session day (Monday 23:00 UTC the day before)', () => {
    expect(dayOf(MON - 3600)).toBe(dayOf(MON));
    expect(weekOf(MON - 3600)).toBe(weekOf(MON));
    // Sunday 18:00 UTC is a Sunday: still the previous week.
    expect(weekOf(MON - 6 * 3600 - 1)).toBe(weekOf(MON) - 1);
  });
});

describe('cleanCloses', () => {
  it('one bar per session day, the later bar wins, bad rows dropped', () => {
    const out = cleanCloses([
      { t: MON + 14.5 * 3600, c: 2 },
      { t: MON, c: 1 },
      { t: MON + DAY, c: NaN },
      { t: MON + DAY, c: -3 },
    ]);
    expect(out).toHaveLength(1);
    expect(out[0]!.c).toBe(2);
  });
});

describe('alignToBenchmark', () => {
  const bench = clean(days(5, (i) => 100 + i)); // Mon-Fri, 00:00 UTC
  it('matches the same day at a different time of day, keeping the benchmark time', () => {
    const member = clean(bench.map((b, i) => ({ t: b.t + 14.5 * 3600, c: 10 + i })));
    const out = alignToBenchmark(bench, member);
    expect(out.map((p) => p.t)).toEqual(bench.map((b) => b.t));
    expect(out.map((p) => p.c)).toEqual([10, 11, 12, 13, 14]);
  });
  it('matches a stamp from the evening before (23:00 UTC) to its session day', () => {
    const member = clean(bench.map((b, i) => ({ t: b.t - 3600, c: 10 + i })));
    expect(alignToBenchmark(bench, member).map((p) => p.c)).toEqual([10, 11, 12, 13, 14]);
  });
  it('fills a skipped day once from the previous close, not twice', () => {
    const member = clean([bench[0]!, bench[1]!, bench[4]!].map((b, i) => ({ t: b.t, c: 10 + i })));
    const out = alignToBenchmark(bench, member);
    expect(out.map((p) => p.t)).toEqual([bench[0]!.t, bench[1]!.t, bench[2]!.t, bench[4]!.t]);
    expect(out[2]).toMatchObject({ c: 11, b: 102 });
  });
  it('does not fill from a close older than 4 calendar days', () => {
    const b = clean([0, 1, 2, 7, 8].map((d) => ({ t: MON + d * DAY, c: 100 + d })));
    const m = clean([{ t: MON, c: 10 }]);
    // day 1 filled (1 day old, once); day 2 would be a second fill; day 7 and 8 are > 4 days old.
    expect(alignToBenchmark(b, m).map((p) => p.day - dayOf(MON))).toEqual([0, 1]);
    const m2 = clean([
      { t: MON, c: 10 },
      { t: MON + 2 * DAY, c: 12 },
    ]);
    expect(alignToBenchmark(b, m2).map((p) => p.day - dayOf(MON))).toEqual([0, 1, 2]);
  });
  it('member days the benchmark lacks are ignored; the benchmark can have gaps', () => {
    const b = clean([0, 2, 4].map((d) => ({ t: MON + d * DAY, c: 100 })));
    const m = clean([0, 1, 2, 3, 4].map((d) => ({ t: MON + d * DAY, c: 10 + d })));
    expect(alignToBenchmark(b, m).map((p) => p.c)).toEqual([10, 12, 14]);
  });
  it('skips benchmark dates before the member starts', () => {
    const out = alignToBenchmark(bench, [bench[3]!]);
    expect(out.map((p) => p.t)).toEqual([bench[3]!.t, bench[4]!.t]);
  });
});

describe('rrgSeries', () => {
  it('first point at index 2n - 1; a steadily outperforming symbol is above 100', () => {
    const n = 4;
    const pairs = Array.from({ length: 20 }, (_, i) => ({
      t: i,
      day: i,
      c: 100 * 1.01 ** i,
      b: 100,
    }));
    const s = rrgSeries(pairs, n);
    expect(s).toHaveLength(20 - (2 * n - 1));
    expect(s[0]!.t).toBe(2 * n - 1);
    expect(s.every((p) => p.ratio > 100)).toBe(true);
  });
  it('a flat relative strength (sd 0) sits on 100/100', () => {
    const pairs = Array.from({ length: 30 }, (_, i) => ({ t: i, day: i, c: 50, b: 100 }));
    const s = rrgSeries(pairs, 5);
    expect(s.length).toBeGreaterThan(0);
    expect(s.every((p) => p.ratio === 100 && p.mom === 100)).toBe(true);
  });
  it('an accelerating relative strength has momentum above 100', () => {
    const pairs = Array.from({ length: 30 }, (_, i) => ({
      t: i,
      day: i,
      c: 100 + i * i * 0.2,
      b: 100,
    }));
    const s = rrgSeries(pairs, 5);
    expect(s[s.length - 1]!.mom).toBeGreaterThan(100);
  });
});

describe('computeRrg', () => {
  const bench = days(400, () => 100, true);
  const member = days(400, (i) => 100 + i * 0.1 + Math.sin(i / 7) * 3, true);
  it('returns tail + 1 points ending on the latest week (weekly)', () => {
    const r = computeRrg('X', bench, member, 'weekly', 8);
    expect(r.points).toHaveLength(9);
    expect(r.points![8]!.t).toBeGreaterThan(r.points![0]!.t);
  });
  it('daily uses the 14-bar window', () => {
    expect(computeRrg('X', bench, member, 'daily', 5).points).toHaveLength(6);
  });
  it('is gated by 2n + tail periods of history', () => {
    const weeks = (m: number) => days(m * 5, (i) => 100 + i, true);
    const need = minHistory('weekly', 8); // 28
    const bench = (m: number) => days(m * 5, () => 100, true);
    expect(computeRrg('X', bench(need - 1), weeks(need - 1), 'weekly', 8).points).toBeNull();
    expect(computeRrg('X', bench(need), weeks(need), 'weekly', 8).points).not.toBeNull();
  });
  it('a longer tail needs more history', () => {
    const b = days(150, () => 100, true);
    const m = days(150, (i) => 100 + i, true); // 30 weeks
    expect(computeRrg('X', b, m, 'weekly', 8).points).not.toBeNull();
    expect(computeRrg('X', b, m, 'weekly', 20).points).toBeNull();
  });
});

describe('quadrantOf / axisExtent', () => {
  it('classifies the four quadrants, 100 counting as the stronger side', () => {
    expect(quadrantOf({ ratio: 101, mom: 101 })).toBe('leading');
    expect(quadrantOf({ ratio: 101, mom: 99 })).toBe('weakening');
    expect(quadrantOf({ ratio: 99, mom: 99 })).toBe('lagging');
    expect(quadrantOf({ ratio: 99, mom: 101 })).toBe('improving');
    expect(quadrantOf({ ratio: 100, mom: 100 })).toBe('leading');
  });
  it('centres on 100 with padding and a floor', () => {
    expect(axisExtent([98, 103])).toBeCloseTo(3 * 1.12, 10);
    expect(axisExtent([100.1])).toBe(1);
    expect(axisExtent([])).toBe(1);
  });
});

describe('week to date', () => {
  const FRI = MON + 4 * DAY;
  const SAT = MON + 5 * DAY;
  it('flags the head when it is in the current week and today is Monday to Friday', () => {
    expect(isWeekToDate(MON + 2 * DAY, MON + 3 * DAY + 3600)).toBe(true);
    expect(isWeekToDate(FRI, FRI + 3600)).toBe(true);
    expect(isWeekToDate(FRI, SAT + 3600)).toBe(false); // weekend: the week is done
    expect(isWeekToDate(MON - 3 * DAY, MON + 3600)).toBe(false); // head is last week's
  });
  it('computeRrg reports it for weekly only', () => {
    const bench = days(400, () => 100, true);
    const member = days(400, (i) => 100 + i * 0.1 + Math.sin(i / 7) * 3, true);
    const last = bench[bench.length - 1]!.t;
    const midWeek = last - 2 * DAY; // the last bar's week, a Wednesday
    const w = computeRrg('X', bench, member, 'weekly', 4, midWeek);
    expect(w.points && w.partial).toBe(true);
    expect(computeRrg('X', bench, member, 'daily', 4, midWeek)).toMatchObject({ partial: false });
    expect(computeRrg('X', bench, member, 'weekly', 4, last + 10 * DAY)).toMatchObject({
      partial: false,
    });
  });
});

describe('niceTicks', () => {
  it('gives round values with 100 among them', () => {
    expect(niceTicks(2.2)).toEqual({ values: [98, 99, 100, 101, 102], decimals: 0 });
    const t = niceTicks(0.7);
    expect(t.values).toContain(100);
    expect(t.decimals).toBe(1);
    for (const e of [1, 3.4, 15]) {
      const n = niceTicks(e).values.length;
      expect(n).toBeGreaterThanOrEqual(3);
      expect(n).toBeLessThanOrEqual(7);
      expect(niceTicks(e).values).toContain(100);
    }
  });
});
