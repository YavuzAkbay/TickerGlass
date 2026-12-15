import { describe, expect, it } from 'vitest';
import { barDate, barsNeeded, findDay, MAX_DAY_BARS, outsideRange } from './dayRange';

const sec = (iso: string) => Date.parse(iso) / 1000;

function cols(rows: [number, number, number, number][]) {
  return {
    time: Float64Array.from(rows.map((r) => r[0])),
    low: Float64Array.from(rows.map((r) => r[1])),
    high: Float64Array.from(rows.map((r) => r[2])),
    close: Float64Array.from(rows.map((r) => r[3])),
  };
}

describe('barDate', () => {
  it('keeps UTC-midnight and New York-midnight bars on their date', () => {
    expect(barDate(sec('2026-03-13T00:00:00Z'))).toBe('2026-03-13');
    expect(barDate(sec('2026-03-13T04:00:00Z'))).toBe('2026-03-13');
  });
  it('moves a Tokyo-midnight bar (previous UTC day) onto its session date', () => {
    expect(barDate(sec('2026-03-12T15:00:00Z'))).toBe('2026-03-13');
  });
});

describe('findDay', () => {
  const bars = cols([
    [sec('2026-03-12T00:00:00Z'), 170, 175, 172],
    [sec('2026-03-13T00:00:00Z'), 171, 178, 177],
    [sec('2026-03-16T00:00:00Z'), 176, 180, 179],
  ]);
  it('returns the bar of the date', () => {
    expect(findDay(bars, '2026-03-13')).toEqual({
      date: '2026-03-13',
      low: 171,
      high: 178,
      close: 177,
    });
  });
  it('is null for a day without a bar', () => {
    expect(findDay(bars, '2026-03-14')).toBeNull();
    expect(findDay(bars, '2026-01-01')).toBeNull();
    expect(findDay(bars, '2026-04-01')).toBeNull();
  });
  it('is null for a broken bar', () => {
    expect(findDay(cols([[sec('2026-03-13T00:00:00Z'), NaN, 5, 4]]), '2026-03-13')).toBeNull();
    expect(findDay(cols([[sec('2026-03-13T00:00:00Z'), 6, 5, 4]]), '2026-03-13')).toBeNull();
  });
});

describe('barsNeeded', () => {
  const now = new Date('2026-12-11T12:00:00Z');
  it('buckets by distance', () => {
    expect(barsNeeded('2026-12-11', now)).toBe(32);
    expect(barsNeeded('2026-11-01', now)).toBe(128);
    expect(barsNeeded('2024-12-11', now)).toBe(1024);
    expect(barsNeeded('2018-01-01', now)).toBe(MAX_DAY_BARS);
  });
  it('is null for bad, future or too-old dates', () => {
    expect(barsNeeded('', now)).toBeNull();
    expect(barsNeeded('2027-01-01', now)).toBeNull();
    expect(barsNeeded('2010-01-01', now)).toBeNull();
  });
});

describe('outsideRange', () => {
  const r = { low: 100, high: 110 };
  it('flags prices clearly outside', () => {
    expect(outsideRange(40, r)).toBe(true);
    expect(outsideRange(120, r)).toBe(true);
  });
  it('allows the range and a small slack', () => {
    expect(outsideRange(105, r)).toBe(false);
    expect(outsideRange(99.8, r)).toBe(false);
    expect(outsideRange(110.4, r)).toBe(false);
  });
});
