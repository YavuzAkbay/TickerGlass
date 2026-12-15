import type { Forecast } from '@tickerglass/portfolio';
import { describe, expect, it } from 'vitest';
import { MONTH_BARS, monthBars, monthLabel, yearBars } from './incomeSeries';

const fc = (months: [string, number][]): Forecast => ({
  months: months.map(([key, net]) => ({ key, gross: net, net })),
  bySymbol: [],
  gross: 0,
  net: 0,
  noData: [],
  missingFx: [],
});
const rec = (key: string, gross: number) => ({ key, gross, net: gross - 1, withholding: 1 });

describe('monthBars', () => {
  const now = new Date(2026, 6, 15, 12).getTime();
  const months = Array.from({ length: 13 }, (_, i): [string, number] => [
    `${2026 + Math.floor((6 + i) / 12)}-${String(((6 + i) % 12) + 1).padStart(2, '0')}`,
    i === 1 ? 5 : 0,
  ]);
  it('covers 24 past months through the last forecast month', () => {
    const bars = monthBars([rec('2026-05', 12), rec('2020-01', 99)], fc(months), now, 'en');
    expect(bars).toHaveLength(MONTH_BARS + 12);
    expect(bars[0]?.key).toBe('2025-08');
    expect(bars[MONTH_BARS - 1]?.key).toBe('2026-07');
    expect(bars.at(-1)?.key).toBe('2027-07');
    expect(bars.find((b) => b.key === '2026-05')?.received).toBe(12);
    expect(bars.find((b) => b.key === '2026-08')?.forecast).toBe(5);
    expect(bars.find((b) => b.key === '2020-01')).toBeUndefined();
    // Axis: years at January, short months at Apr/Jul/Oct, one current bar.
    expect(bars.find((b) => b.key === '2026-01')).toMatchObject({ tick: '2026', major: true });
    expect(bars.find((b) => b.key === '2026-04')).toMatchObject({ tick: 'Apr', major: false });
    expect(bars.find((b) => b.key === '2026-02')?.tick).toBeNull();
    expect(bars.filter((b) => b.current).map((b) => b.key)).toEqual(['2026-07']);
  });
  it('without a forecast ends at the current month', () => {
    expect(monthBars([], null, now, 'en')).toHaveLength(MONTH_BARS);
  });
});

describe('yearBars', () => {
  it('fills gaps and adds the forecast to its year', () => {
    const bars = yearBars(
      [rec('2024', 100), rec('2026', 40)],
      fc([
        ['2026-12', 10],
        ['2027-01', 7],
      ]),
      new Date(2026, 6, 1).getTime(),
    );
    expect(bars.map((b) => [b.key, b.received, b.forecast])).toEqual([
      ['2024', 100, 0],
      ['2025', 0, 0],
      ['2026', 40, 10],
      ['2027', 0, 7],
    ]);
  });
  it('is empty without data', () => {
    expect(yearBars([], null, 0)).toEqual([]);
  });
});

describe('monthLabel', () => {
  it('formats the calendar month whatever the timezone', () => {
    expect(monthLabel('en', '2026-03')).toBe('Mar 2026');
  });
});
