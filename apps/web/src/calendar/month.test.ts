import { describe, expect, it } from 'vitest';
import type { CalendarItem } from './api';
import type { MacroItem } from './macroApi';
import { nyDay, nyTime } from './macroDays';
import {
  agendaDays,
  bucketByDay,
  cellEntries,
  coverage,
  cutoffDay,
  monthGrid,
  monthsFrom,
  moveDay,
  pageGrid,
  rankCompanies,
  shiftMonths,
} from './month';

const at = (iso: string) => Date.parse(iso) / 1000;

const item = (symbol: string, t: number, over: Partial<CalendarItem> = {}): CalendarItem => ({
  symbol,
  name: symbol,
  kind: 'earnings',
  t,
  mcap: null,
  ...over,
});

const release = (slug: string, t: number, impact: MacroItem['impact'] = 'high'): MacroItem => ({
  slug,
  title: slug,
  period: null,
  impact,
  t,
  source: 'bls',
});

describe('bucketByDay', () => {
  it('takes company dates in UTC and releases in New York', () => {
    // Midnight UTC is still Dec 1 in New York; a company date stays Dec 2.
    const items = [
      item('A', at('2026-12-02T00:00:00Z')),
      item('D', at('2026-12-02T00:00:00Z'), { kind: 'dividend' }),
    ];
    const days = bucketByDay(items, [
      release('b', at('2026-12-02T13:30:00Z')),
      release('a', at('2026-12-02T01:00:00Z')),
    ]);
    expect(days.get('2026-12-02')?.companies.map((i) => i.symbol)).toEqual(['A', 'D']);
    expect(days.get('2026-12-02')?.economic.map((i) => i.slug)).toEqual(['b']);
    expect(days.get('2026-12-01')?.economic.map((i) => i.slug)).toEqual(['a']);
    expect(items.map((i) => i.symbol)).toEqual(['A', 'D']);
  });
});

describe('New York time', () => {
  it('keeps 8:30 AM across both clock changes', () => {
    expect([nyTime(at('2027-03-12T13:30:00Z')), nyTime(at('2027-03-15T12:30:00Z'))]).toEqual([
      '8:30 AM',
      '8:30 AM',
    ]);
    expect([nyTime(at('2026-10-30T12:30:00Z')), nyTime(at('2026-11-02T13:30:00Z'))]).toEqual([
      '8:30 AM',
      '8:30 AM',
    ]);
    // 04:30 UTC is the evening before under EST, but already the same day under EDT.
    expect(nyDay(at('2027-03-14T04:30:00Z'))).toBe('2027-03-13');
    expect(nyDay(at('2027-03-15T04:30:00Z'))).toBe('2027-03-15');
    expect(nyDay(at('2026-11-02T04:30:00Z'))).toBe('2026-11-01');
  });
});

describe('monthGrid', () => {
  const days = (month: string) => monthGrid(month).flat().filter(Boolean);

  it('puts Monday first and leaves other months blank', () => {
    const grid = monthGrid('2026-12');
    expect(grid[0]).toEqual([
      null,
      '2026-12-01',
      '2026-12-02',
      '2026-12-03',
      '2026-12-04',
      '2026-12-05',
      '2026-12-06',
    ]);
    expect(grid.at(-1)).toEqual([
      '2026-12-28',
      '2026-12-29',
      '2026-12-30',
      '2026-12-31',
      null,
      null,
      null,
    ]);
  });

  it('gives a month starting on Sunday a first week of one day', () => {
    const grid = monthGrid('2026-11');
    expect(grid[0]).toEqual([null, null, null, null, null, null, '2026-11-01']);
    expect(grid).toHaveLength(6);
  });

  it('knows leap February', () => {
    expect(days('2028-02')).toHaveLength(29);
    expect(days('2027-02')).toHaveLength(28);
    expect(monthGrid('2027-02')).toHaveLength(4);
  });
});

describe('pageGrid', () => {
  it('starts the current month at this week and runs on into the next', () => {
    const grid = pageGrid('2026-12', '2026-12-29');
    expect(grid).toHaveLength(5);
    expect(grid[0]![0]).toBe('2026-12-28');
    expect(grid[4]![6]).toBe('2027-01-31');
    expect(pageGrid('2027-01', '2026-12-29')).toEqual(monthGrid('2027-01'));
  });

  it('is the plain month at its start', () => {
    expect(pageGrid('2026-12', '2026-12-01')).toEqual(monthGrid('2026-12'));
  });
});

describe('months', () => {
  it('reaches from this month to the month of the 90th day', () => {
    expect(monthsFrom('2026-12-29')).toEqual(['2026-12', '2027-01', '2027-02', '2027-03']);
    expect(monthsFrom('2027-01-01')).toEqual(['2027-01', '2027-02', '2027-03']);
  });

  it('keeps the day number across months, or takes the last day', () => {
    expect(shiftMonths('2027-01-31', 1)).toBe('2027-02-28');
    expect(shiftMonths('2027-03-15', -1)).toBe('2027-02-15');
  });
});

describe('moveDay', () => {
  const months = ['2026-12', '2027-01'];
  const move = (key: string, day = '2026-12-16') => moveDay(key, day, months);

  it('moves by day, week, week end and month', () => {
    expect(
      ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End', 'PageDown'].map((k) =>
        move(k),
      ),
    ).toEqual([
      '2026-12-15',
      '2026-12-17',
      '2026-12-09',
      '2026-12-23',
      '2026-12-14',
      '2026-12-20',
      '2027-01-16',
    ]);
    expect(move('Enter')).toBeNull();
  });

  it('stays inside the months on offer, and in the month for Home and End', () => {
    expect(move('PageUp')).toBe('2026-12-01');
    expect(move('ArrowRight', '2027-01-31')).toBe('2027-01-31');
    expect(move('Home', '2026-12-02')).toBe('2026-12-01');
    expect(move('End', '2026-12-30')).toBe('2026-12-31');
  });
});

describe('agendaDays', () => {
  const day = (d: string) => item(d, at(`${d}T00:00:00Z`));

  it('starts at the chosen day, empty or not, and skips empty days', () => {
    const days = bucketByDay([day('2026-12-10'), day('2026-12-01'), day('2026-12-15')], []);
    expect(agendaDays(days, '2026-12-03')).toEqual(['2026-12-03', '2026-12-10', '2026-12-15']);
    expect(agendaDays(days, '2026-12-10')).toEqual(['2026-12-10', '2026-12-15']);
  });

  it('stops at seven days', () => {
    const many = Array.from({ length: 12 }, (_, i) =>
      day(`2026-12-${String(i + 1).padStart(2, '0')}`),
    );
    expect(agendaDays(bucketByDay(many, []), '2026-12-01')).toHaveLength(7);
  });
});

describe('what the server did not send', () => {
  const t = at('2026-12-30T00:00:00Z');

  it('cuts only a full answer', () => {
    expect(cutoffDay([item('A', t)], 2)).toBeNull();
    expect(cutoffDay([item('A', t), item('B', t)], 2)).toBe('2026-12-30');
  });

  it('marks past, far, cut and partial days', () => {
    const on = (day: string, cut: string | null = null) => coverage(day, '2026-12-28', cut);
    expect(on('2026-12-27')).toBe('full');
    expect(on('2026-12-26')).toBe('past');
    expect(on('2027-03-27')).toBe('full');
    expect(on('2027-03-28')).toBe('later');
    expect(on('2026-12-30', '2026-12-30')).toBe('partial');
    expect(on('2026-12-31', '2026-12-30')).toBe('cut');
  });
});

describe('ranking', () => {
  const companies = [
    item('SMALL', 0, { mcap: 1 }),
    item('NONE', 0),
    item('BIG', 0, { mcap: 9 }),
    item('MINE', 0),
  ];
  const mine = (s: string) => s === 'MINE';

  it('puts mine first, then by market cap with unknown last', () => {
    expect(rankCompanies(companies, mine).map((i) => i.symbol)).toEqual([
      'MINE',
      'BIG',
      'SMALL',
      'NONE',
    ]);
  });

  it('fills a large day with important releases, then mine', () => {
    const entries = cellEntries(
      { companies, economic: [release('low', 0, 'low'), release('high', 1)] },
      mine,
    );
    expect(entries.map((e) => ('slug' in e ? e.slug : e.symbol))).toEqual([
      'high',
      'MINE',
      'low',
      'BIG',
      'SMALL',
      'NONE',
    ]);
  });
});
