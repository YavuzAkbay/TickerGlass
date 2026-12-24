import { describe, expect, it } from 'vitest';
import { lacksExtendedVolume } from './extendedVolume';

const info = { timezone: 'America/New_York', session: '0930-1600' };
/** Bars on 2026-12-23 (New York is UTC-5): [hour, minute, volume]. */
const bars = (...rows: [number, number, number][]) => ({
  length: rows.length,
  time: Float64Array.from(rows, ([h, m]) => Date.UTC(2026, 11, 23, h + 5, m) / 1000),
  volume: Float64Array.from(rows, (r) => r[2]),
});

describe('lacksExtendedVolume', () => {
  it('is true when only regular bars have volume', () => {
    expect(lacksExtendedVolume(bars([9, 0, 0], [9, 25, 0], [9, 30, 500]), info)).toBe(true);
  });
  it('is false when pre-market bars have volume', () => {
    expect(lacksExtendedVolume(bars([9, 0, 0], [9, 25, 3], [9, 30, 500]), info)).toBe(false);
  });
  it('is false without pre-market bars', () => {
    expect(lacksExtendedVolume(bars([9, 30, 500], [9, 35, 0]), info)).toBe(false);
  });
  it('is false when the symbol has no volume at all', () => {
    expect(lacksExtendedVolume(bars([9, 0, 0], [9, 30, 0]), info)).toBe(false);
  });
  it('is false for overnight and unknown sessions', () => {
    const b = bars([9, 0, 0], [9, 30, 500]);
    expect(lacksExtendedVolume(b, { ...info, session: '1800-1700' })).toBe(false);
    expect(lacksExtendedVolume(b, { ...info, session: null })).toBe(false);
    expect(lacksExtendedVolume(b, null)).toBe(false);
  });
});
