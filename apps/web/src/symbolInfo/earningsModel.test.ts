import { describe, expect, it } from 'vitest';
import {
  buildRecap,
  earningsBrief,
  epsHistory,
  lastReport,
  MAX_RECAP_CHARS,
  quarterTrend,
  reaction,
  reportTiming,
  type DailyBars,
} from './earningsModel';

const utc = (iso: string): number => Date.parse(iso) / 1000;

describe('reportTiming', () => {
  it('reads New York time across DST', () => {
    // Summer (EDT, UTC-4)
    expect(reportTiming(utc('2026-07-15T12:30:00Z'))).toEqual({
      date: '2026-07-15',
      timing: 'bmo',
    });
    expect(reportTiming(utc('2026-07-15T20:00:00Z'))).toEqual({
      date: '2026-07-15',
      timing: 'amc',
    });
    expect(reportTiming(utc('2026-07-15T13:30:00Z')).timing).toBe('unknown');
    // Winter (EST, UTC-5)
    expect(reportTiming(utc('2026-12-10T13:00:00Z'))).toEqual({
      date: '2026-12-10',
      timing: 'bmo',
    });
    expect(reportTiming(utc('2026-12-10T21:00:00Z'))).toEqual({
      date: '2026-12-10',
      timing: 'amc',
    });
    expect(reportTiming(utc('2026-12-10T14:30:00Z')).timing).toBe('unknown');
    expect(reportTiming(utc('2026-12-10T15:59:00Z')).timing).toBe('unknown');
  });

  it('a date-only time has no timing and keeps its UTC day', () => {
    expect(reportTiming(utc('2026-12-10T00:00:00Z'))).toEqual({
      date: '2026-12-10',
      timing: 'unknown',
    });
  });

  it('midnight in New York is unknown', () => {
    expect(reportTiming(utc('2026-12-10T05:00:00Z'))).toEqual({
      date: '2026-12-10',
      timing: 'unknown',
    });
  });
});

describe('lastReport', () => {
  const now = utc('2026-12-18T00:00:00Z');
  it('takes the latest reported event not in the future', () => {
    const r = lastReport(
      [
        { t: utc('2026-08-01T20:30:00Z'), epsActual: 1, epsEstimate: 1, surprisePercent: 0 },
        { t: utc('2026-11-01T21:30:00Z'), epsActual: 1.2, epsEstimate: 1, surprisePercent: 20 },
        { t: utc('2027-02-01T20:30:00Z'), epsEstimate: 1.3 },
        { t: utc('2026-12-01T20:30:00Z'), epsEstimate: 1.3 },
      ],
      now,
    );
    expect(r).toMatchObject({ t: utc('2026-11-01T21:30:00Z'), epsActual: 1.2, timing: 'amc' });
    expect(r?.surprisePercent).toBe(20);
  });
  it('is null without a reported event', () => {
    expect(lastReport(undefined, now)).toBeNull();
    expect(lastReport([{ t: utc('2026-11-01T21:30:00Z'), epsEstimate: 1 }], now)).toBeNull();
  });
  it('derives the surprise from the estimate when the provider omits it', () => {
    const r = lastReport([{ t: utc('2026-11-01T12:00:00Z'), epsActual: 1.1, epsEstimate: 1 }], now);
    expect(r?.surprisePercent).toBeCloseTo(10);
  });
});

function bars(rows: [string, number, number, number][]): DailyBars {
  return {
    time: rows.map(([d]) => utc(`${d}T00:00:00Z`)),
    open: rows.map((r) => r[1]),
    close: rows.map((r) => r[2]),
    volume: rows.map((r) => r[3]),
  };
}

describe('reaction', () => {
  const days = [
    '2026-10-29',
    '2026-10-30',
    '2026-11-02',
    '2026-11-03',
    '2026-11-04',
    '2026-11-05',
    '2026-11-06',
    '2026-11-09',
  ];
  const stock = bars(
    days.map((d, i) => {
      if (i === 6) return [d, 108, 110, 3000];
      if (i === 7) return [d, 110, 112, 1500];
      return [d, 100, 100, 1000];
    }),
  );
  const spy = bars(days.map((d, i) => [d, 500, i === 6 ? 505 : 500, 1]));

  it('after close measures the next session', () => {
    const r = reaction(stock, spy, { date: '2026-11-05', timing: 'amc' });
    expect(r?.day).toBe('2026-11-06');
    expect(r?.priorClose).toBe(100);
    expect(r?.gapPct).toBeCloseTo(8);
    expect(r?.dayPct).toBeCloseTo(10);
    expect(r?.spyDayPct).toBeCloseTo(1);
    expect(r?.excessPct).toBeCloseTo(9);
    expect(r?.relVolume).toBeCloseTo(3);
    expect(r?.drift5Pct).toBeNull();
  });

  it('before open measures the report day itself', () => {
    const r = reaction(stock, spy, { date: '2026-11-06', timing: 'bmo' });
    expect(r?.day).toBe('2026-11-06');
  });

  it('computes the 5-session drift when the bars reach it', () => {
    const closes = [100, 100, 110, 111, 112, 113, 114, 115];
    const more = bars(closes.map((c, i) => [`2026-11-0${i + 1}`, c, c, 1000]));
    // reaction on 11-03 (index 2, 110) vs prior close 100; the 5th session is index 6 (114)
    const r = reaction(more, null, { date: '2026-11-03', timing: 'bmo' });
    expect(r?.drift5Pct).toBeCloseTo(14);
    // no prior close when the reaction is the first bar
    const first = reaction(more, null, { date: '2026-11-01', timing: 'bmo' });
    expect(first?.priorClose).toBeNull();
    expect(first?.dayPct).toBeNull();
  });

  it('leaves SPY fields null without SPY bars', () => {
    const r = reaction(stock, null, { date: '2026-11-06', timing: 'bmo' });
    expect(r?.spyDayPct).toBeNull();
    expect(r?.excessPct).toBeNull();
    expect(r?.dayPct).toBeCloseTo(10);
  });

  it('is null when the bars stop before the reaction session', () => {
    expect(reaction(stock, spy, { date: '2026-12-01', timing: 'bmo' })).toBeNull();
    expect(reaction(stock, spy, { date: '2026-11-09', timing: 'amc' })).toBeNull();
    expect(reaction(null, null, { date: '2026-11-09', timing: 'bmo' })).toBeNull();
  });
});

describe('quarterTrend', () => {
  const report = { t: utc('2026-11-05T21:00:00Z'), date: '2026-11-05' };
  const income = {
    periods: ['2025-09-30', '2025-12-31', '2026-03-31', '2026-06-30', '2026-09-30', '2026-12-31'],
    availableAt: [
      '2025-10-30',
      '2026-02-01',
      '2026-05-01',
      '2026-08-01',
      '2026-11-04',
      '2027-02-01',
    ],
    rows: {
      'Total Revenue': [100, 110, 120, 130, 150, 999],
      'Net Income': [10, 11, 12, 13, 30, 999],
      'Diluted EPS': [1, 1.1, 1.2, 1.3, 1.5, 9],
    },
  };

  it('keeps quarters public by the report and computes year over year', () => {
    const t = quarterTrend(income, { trailingPE: 20, profitMargins: 0.2 } as never, report);
    expect(t?.quarters.map((q) => q.period)).toEqual([
      '2025-09-30',
      '2025-12-31',
      '2026-03-31',
      '2026-06-30',
      '2026-09-30',
    ]);
    expect(t?.basis).toBe('yoy');
    expect(t?.revenueGrowthPct).toBeCloseTo(50);
    expect(t?.netIncomeGrowthPct).toBeCloseTo(200);
    expect(t?.quarters[4]?.netMarginPct).toBeCloseTo(20);
    expect(t?.trailingPE).toBe(20);
    expect(t?.profitMarginPct).toBeCloseTo(20);
  });

  it('falls back to quarter over quarter with fewer quarters', () => {
    const t = quarterTrend(
      {
        periods: ['2026-06-30', '2026-09-30'],
        rows: { Revenue: [100, 120], NetIncome: [10, 12], 'EPS Diluted': [1, 1.2] },
      },
      null,
      report,
    );
    expect(t?.basis).toBe('qoq');
    expect(t?.revenueGrowthPct).toBeCloseTo(20);
    expect(t?.epsGrowthPct).toBeCloseTo(20);
  });

  it('without availableAt drops periods ending after the report date, and sorts descending input', () => {
    const t = quarterTrend(
      {
        periods: ['2026-12-31', '2026-09-30', '2026-06-30'],
        rows: { TotalRevenue: [9, 3, 2] },
      },
      null,
      report,
    );
    expect(t?.quarters.map((q) => q.period)).toEqual(['2026-06-30', '2026-09-30']);
  });

  it('skips missing rows and is null with nothing at all', () => {
    const t = quarterTrend({ periods: ['2026-09-30'], rows: { Revenue: [5] } }, null, report);
    expect(t?.quarters[0]).toMatchObject({ revenue: 5, netIncome: null, eps: null });
    expect(quarterTrend(null, null, report)).toBeNull();
    expect(quarterTrend({ periods: ['2026-09-30'], rows: {} }, {}, report)).toBeNull();
  });
});

describe('epsHistory', () => {
  it('counts beats, misses and in-line quarters over the last 8', () => {
    const ev = (i: number, a: number, e: number | null) => ({
      t: 1_700_000_000 + i * 90 * 86_400,
      epsActual: a,
      epsEstimate: e,
    });
    const h = epsHistory([
      ev(0, 99, 1), // oldest, falls out of the last 8
      ev(1, 1.1, 1), // +10
      ev(2, 0.9, 1), // -10
      ev(3, 1.005, 1), // +0.5 in line
      ev(4, 1, null), // no surprise
      ev(5, 1.2, 1), // +20
      ev(6, 1, 1),
      ev(7, 1, 1),
      ev(8, 1, 1),
      { t: 1_900_000_000, epsEstimate: 1 }, // not reported
    ]);
    expect(h).toMatchObject({ quarters: 8, beats: 2, misses: 1, inLine: 4 });
    expect(h?.avgSurprisePct).toBeCloseTo((10 - 10 + 0.5 + 20) / 7);
  });
  it('is null without reports', () => {
    expect(epsHistory([])).toBeNull();
  });
});

describe('earningsBrief', () => {
  const report = lastReport(
    [{ t: utc('2026-11-05T21:00:00Z'), epsActual: 1.2, epsEstimate: 1, surprisePercent: 20 }],
    utc('2026-12-18T00:00:00Z'),
  )!;
  it('writes n/a for missing values and names the timing', () => {
    const text = earningsBrief({
      symbol: 'AAPL',
      name: 'Apple',
      report,
      reaction: null,
      trend: null,
      history: null,
      currency: 'USD',
    });
    expect(text).toContain('AAPL (Apple)');
    expect(text).toContain('after the close');
    expect(text).toContain('gap (open vs prior close): n/a');
    expect(text).toContain('EPS history: not available');
    expect(text).toContain('surprise +20.0%');
  });
  it('is capped', () => {
    const quarters = Array.from({ length: 5 }, (_, i) => ({
      period: `2026-0${i + 1}-01`,
      revenue: 1,
      netIncome: 1,
      eps: 1,
      netMarginPct: 1,
    }));
    const text = earningsBrief({
      symbol: 'X'.repeat(MAX_RECAP_CHARS),
      report,
      reaction: null,
      trend: {
        quarters,
        basis: null,
        revenueGrowthPct: null,
        netIncomeGrowthPct: null,
        epsGrowthPct: null,
        trailingPE: null,
        forwardPE: null,
        profitMarginPct: null,
      },
      history: null,
    });
    expect(text.length).toBe(MAX_RECAP_CHARS);
  });
});

describe('reaction guards', () => {
  const rows = (days: string[]): DailyBars =>
    bars(days.map((d) => [d, 100, 100, 1000] as [string, number, number, number]));

  it('returns null when the first session found is far after the report', () => {
    const b = rows(['2026-10-01', '2026-10-02', '2026-11-20']);
    expect(reaction(b, null, { date: '2026-11-05', timing: 'bmo' })).toBeNull();
  });

  it('marks a reaction session that is still open and drops volume and drift', () => {
    const b = bars([
      ...['2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04', '2026-12-07', '2026-12-08'].map(
        (d) => [d, 100, 100, 1000] as [string, number, number, number],
      ),
      ['2026-12-09', 100, 105, 400],
    ]);
    const report = { date: '2026-12-09', timing: 'bmo' as const };
    // 11:00 New York (16:00 UTC) on the reaction day
    const open = reaction(b, null, report, utc('2026-12-09T16:00:00Z'));
    expect(open).toMatchObject({ sessionOpen: true, relVolume: null, drift5Pct: null });
    expect(open?.dayPct).toBeCloseTo(5);
    // after the close
    const done = reaction(b, null, report, utc('2026-12-09T22:00:00Z'));
    expect(done).toMatchObject({ sessionOpen: false });
    expect(done?.relVolume).toBeCloseTo(0.4);
  });

  it('adds the intraday line to the brief', () => {
    const r = lastReport(
      [{ t: utc('2026-12-09T12:00:00Z'), epsActual: 1, epsEstimate: 1 }],
      utc('2026-12-09T16:00:00Z'),
    )!;
    const text = earningsBrief({
      symbol: 'A',
      report: r,
      reaction: {
        day: '2026-12-09',
        priorClose: 100,
        gapPct: 1,
        dayPct: 5,
        spyDayPct: null,
        excessPct: null,
        drift5Pct: null,
        relVolume: null,
        sessionOpen: true,
      },
      trend: null,
      history: null,
    });
    expect(text).toContain('Reaction session still open; day move is intraday.');
  });
});

describe('buildRecap', () => {
  const days = [
    '2026-10-26',
    '2026-10-27',
    '2026-10-28',
    '2026-10-29',
    '2026-10-30',
    '2026-11-02',
    '2026-11-03',
    '2026-11-04',
    '2026-11-05',
    '2026-11-06',
  ];
  const stock = bars(
    days.map(
      (d, i) =>
        (i === 9 ? [d, 108, 110, 2000] : [d, 100, 100, 1000]) as [string, number, number, number],
    ),
  );
  const spy = bars(
    days.map((d, i) => [d, 500, i === 9 ? 505 : 500, 1] as [string, number, number, number]),
  );
  const earnings = [
    { t: utc('2026-11-05T21:30:00Z'), epsActual: 1.2, epsEstimate: 1, surprisePercent: 20 },
    { t: utc('2026-08-05T21:30:00Z'), epsActual: 0.9, epsEstimate: 1, surprisePercent: -10 },
  ];
  const fundamentals = {
    info: { longName: 'Acme Corp', currency: 'USD', trailingPE: 25 },
    income: {
      periods: ['2026-06-30', '2026-09-30'],
      rows: { 'Total Revenue': [1e9, 1.2e9], 'Net Income': [1e8, 1.5e8], 'Diluted EPS': [1, 1.2] },
    },
  };

  it('builds the numbers and a brief that contains them', () => {
    const r = buildRecap({
      symbol: 'ACME',
      earnings,
      bars: stock,
      spyBars: spy,
      fundamentals,
      now: utc('2026-11-20T00:00:00Z'),
    })!;
    expect(r.report.timing).toBe('amc');
    expect(r.reaction).toMatchObject({ day: '2026-11-06' });
    expect(r.reaction?.dayPct).toBeCloseTo(10);
    expect(r.history).toMatchObject({ beats: 1, misses: 1 });
    expect(r.trend?.basis).toBe('qoq');
    expect(r.brief).toContain('ACME (Acme Corp)');
    expect(r.brief).toContain('after the close');
    expect(r.brief).toContain('gap (open vs prior close): +8.0%');
    expect(r.brief).toContain('day (close vs prior close): +10.0%');
    expect(r.brief).toContain('excess vs SPY: +9.0%');
    expect(r.brief).toContain('volume vs 20-session average: 2.0x');
    expect(r.brief).toContain('revenue 1.2B');
    expect(r.brief).toContain('EPS history (last 2 reports): 1 beats, 1 misses');
  });

  it('degrades to n/a without bars or fundamentals, and is null without a report', () => {
    const r = buildRecap({
      symbol: 'ACME',
      earnings,
      bars: null,
      spyBars: null,
      fundamentals: undefined,
      now: utc('2026-11-20T00:00:00Z'),
    })!;
    expect(r.reaction).toBeNull();
    expect(r.brief).toContain('day (close vs prior close): n/a');
    expect(
      buildRecap({
        symbol: 'X',
        earnings: [],
        bars: stock,
        spyBars: spy,
        fundamentals,
        now: utc('2026-11-20T00:00:00Z'),
      }),
    ).toBeNull();
  });
});
