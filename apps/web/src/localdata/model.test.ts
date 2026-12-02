import { describe, expect, it } from 'vitest';
import type { LocalSymbol } from './api';
import { EMPTY_FORM, formatBarTime, importParams, replacedSeries, timezones } from './model';
import { nameFromFile, toLocalSymbol } from './symbol';

const existing: LocalSymbol = {
  symbol: 'LOCAL:ACME',
  name: 'Acme',
  type: 'index',
  currency: 'EUR',
  timezone: 'Europe/Berlin',
  updatedAt: 0,
  series: [{ interval: '1d', bars: 3, from: 0, to: 172_800 }],
};

describe('LOCAL: symbols', () => {
  it.each([
    ['acme', 'LOCAL:ACME'],
    [' local:Acme ', 'LOCAL:ACME'],
    ['BRK.B', 'LOCAL:BRK.B'],
    ['ES_1-DAY', 'LOCAL:ES_1-DAY'],
    ['A'.repeat(26), `LOCAL:${'A'.repeat(26)}`],
  ])('%j -> %s', (input, symbol) => {
    expect(toLocalSymbol(input)).toBe(symbol);
  });

  it.each(['', 'LOCAL:', 'A B', '.A', 'A.', 'A..B', 'A/B', 'LOCAL:LOCAL:A', 'A'.repeat(27)])(
    'rejects %j',
    (input) => {
      expect(toLocalSymbol(input)).toBeNull();
    },
  );

  it('suggests a valid name from a file name', () => {
    expect(nameFromFile('Acme daily (2024).csv')).toBe('ACME-DAILY-2024');
    expect(nameFromFile('__acme__.csv')).toBe('ACME');
    const long = nameFromFile(`${'abcd '.repeat(10)}.csv`);
    expect(toLocalSymbol(long)).toBe(`LOCAL:${long}`);
    expect(nameFromFile('???.csv')).toBe('');
  });
});

describe('importParams', () => {
  it('sends only what was chosen', () => {
    expect(importParams(EMPTY_FORM, undefined)).toEqual({ interval: '1d' });
    expect(
      importParams(
        {
          ...EMPTY_FORM,
          interval: '5m',
          timezone: 'UTC',
          dateOrder: 'dmy',
          decimal: 'comma',
          columns: { time: 'When', clock: 'Hour', adjClose: 'Adj', open: '' },
        },
        undefined,
      ),
    ).toEqual({
      interval: '5m',
      timezone: 'UTC',
      dateOrder: 'dmy',
      decimal: 'comma',
      timeColumn: 'When',
      clockColumn: 'Hour',
      adjCloseColumn: 'Adj',
    });
  });

  it('keeps the name, type and currency of an existing symbol', () => {
    expect(importParams(EMPTY_FORM, existing)).toEqual({
      interval: '1d',
      name: 'Acme',
      type: 'index',
      currency: 'EUR',
    });
  });

  it('keeps the stored timezone while other series would survive the import', () => {
    const form = { ...EMPTY_FORM, timezone: 'Asia/Tokyo' };
    // The only series is replaced: the zone may change.
    expect(importParams(form, existing).timezone).toBe('Asia/Tokyo');
    expect(importParams(EMPTY_FORM, existing).timezone).toBeUndefined();
    // Another interval stays: the choice (or the server default) gives way to the stored zone.
    expect(importParams({ ...form, interval: '5m' }, existing).timezone).toBe('Europe/Berlin');
    const two = {
      ...existing,
      series: [...existing.series, { ...existing.series[0]!, interval: '5m' }],
    };
    expect(importParams(form, two).timezone).toBe('Europe/Berlin');
    expect(importParams(EMPTY_FORM, two).timezone).toBe('Europe/Berlin');
    expect(importParams(form, { ...existing, series: [] }).timezone).toBe('Asia/Tokyo');
  });

  it('knows which series an import replaces', () => {
    expect(replacedSeries(existing, '1d')?.bars).toBe(3);
    expect(replacedSeries(existing, '5m')).toBeUndefined();
    expect(replacedSeries(undefined, '1d')).toBeUndefined();
  });
});

describe('times', () => {
  const noonUtc = Date.parse('2026-03-05T23:30:00Z') / 1000;

  it('shows a bar in the symbol timezone, with the clock for intraday only', () => {
    expect(formatBarTime(noonUtc, 'UTC', '1d')).toBe('2026-03-05');
    expect(formatBarTime(noonUtc, 'Europe/Berlin', '5m')).toBe('2026-03-06 00:30');
    expect(formatBarTime(noonUtc, 'UTC', '1mo')).toBe('2026-03-05');
    expect(formatBarTime(noonUtc, 'Not/AZone', '60m')).toBe('2026-03-05 23:30');
  });

  it('offers UTC first', () => {
    const zones = timezones();
    expect(zones[0]).toBe('UTC');
    expect(zones.filter((z) => z === 'UTC')).toHaveLength(1);
    expect(zones).toContain('Europe/Berlin');
  });
});
