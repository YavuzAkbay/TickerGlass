import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MacroView, type MacroViewProps } from './MacroCalendar';
import {
  hasMacroGap,
  macroCache,
  macroQuery,
  type MacroItem,
  type MacroResponse,
} from './macroApi';
import { groupByNyDay, nyDay, nyTime } from './macroDays';
import { useCalendarPrefs } from './prefs';
import { CALENDAR_TTL_MS, pickAnswer } from './requestCache';

const at = (iso: string) => Date.parse(iso) / 1000;

const item = (slug: string, t: number, over: Partial<MacroItem> = {}): MacroItem => ({
  slug,
  title: slug.toUpperCase(),
  period: null,
  impact: 'high',
  t,
  source: 'bls',
  ...over,
});

const response = (over: Partial<MacroResponse> = {}): MacroResponse => ({
  enabled: true,
  start: at('2026-12-01T05:00:00Z'),
  // Exclusive: New York midnight after Dec 30.
  end: at('2026-12-31T05:00:00Z'),
  items: [],
  sources: [{ id: 'bls', ok: true, updatedAt: null, coveredUntil: '2027-12-31' }],
  ...over,
});

describe('New York days', () => {
  it('puts an instant past the UTC date line on the New York date', () => {
    // 01:00 UTC on Dec 2 is still the evening of Dec 1 in New York.
    expect(nyDay(at('2026-12-02T01:00:00Z'))).toBe('2026-12-01');
    const groups = groupByNyDay(
      [item('b', at('2026-12-02T13:30:00Z')), item('a', at('2026-12-02T01:00:00Z'))],
      at('2026-12-02T02:00:00Z'),
    );
    expect(groups.map((g) => [g.day, g.offset, g.items.map((i) => i.slug)])).toEqual([
      ['2026-12-01', 0, ['a']],
      ['2026-12-02', 1, ['b']],
    ]);
  });

  it('keeps 8:30 AM across the spring change', () => {
    const before = at('2027-03-12T13:30:00Z');
    const after = at('2027-03-15T12:30:00Z');
    expect([nyTime(before), nyTime(after)]).toEqual(['8:30 AM', '8:30 AM']);
    // 04:30 UTC is the evening before under EST, but already the same day under EDT.
    expect(nyDay(at('2027-03-14T04:30:00Z'))).toBe('2027-03-13');
    expect(nyDay(at('2027-03-15T04:30:00Z'))).toBe('2027-03-15');
    expect(groupByNyDay([item('a', after)], before)[0]?.offset).toBe(3);
  });

  it('keeps 8:30 AM across the autumn change', () => {
    const before = at('2026-10-30T12:30:00Z');
    const after = at('2026-11-02T13:30:00Z');
    expect([nyTime(before), nyTime(after)]).toEqual(['8:30 AM', '8:30 AM']);
    expect(nyDay(at('2026-11-01T04:30:00Z'))).toBe('2026-11-01');
    expect(nyDay(at('2026-11-02T04:30:00Z'))).toBe('2026-11-01');
    expect(groupByNyDay([item('a', after)], before)[0]?.offset).toBe(3);
  });
});

describe('macro cache', () => {
  afterEach(() => {
    macroCache.clear();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  const stub = (status: number) => {
    const fetchMock = vi.fn(async (_url: unknown, _init?: unknown) =>
      Response.json(status === 200 ? response() : { detail: 'boom' }, { status }),
    );
    vi.stubGlobal('fetch', fetchMock);
    return fetchMock;
  };

  it('asks with days and impact and keeps the answer for two minutes', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const fetchMock = stub(200);
    const query = macroQuery({ days: 14, impact: 'medium' });
    await macroCache.fetch(query);
    await macroCache.fetch(query);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(fetchMock.mock.calls[0]?.[0])).toContain('/calendar/macro?days=14&impact=medium');
    expect(macroCache.cached(query)).toEqual(response());
    expect(macroCache.cached(macroQuery({ days: 14, impact: 'high' }))).toBeUndefined();
    vi.setSystemTime(Date.now() + CALENDAR_TTL_MS);
    expect(macroCache.cached(query)).toBeUndefined();
  });

  it('asks again on a new date, with the same request', async () => {
    const fetchMock = stub(200);
    const query = macroQuery({ days: 7, impact: 'low' });
    await macroCache.fetch(query, undefined, '2026-12-01');
    expect(macroCache.cached(query, Date.now(), '2026-12-02')).toBeUndefined();
    await macroCache.fetch(query, undefined, '2026-12-02');
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls[1]?.[0]).toEqual(fetchMock.mock.calls[0]?.[0]);
  });

  it('does not cache a failure', async () => {
    const fetchMock = stub(500);
    const query = macroQuery({ days: 7, impact: 'low' });
    await expect(macroCache.fetch(query)).rejects.toThrow();
    await expect(macroCache.fetch(query)).rejects.toThrow();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});

describe('pickAnswer', () => {
  const res = { queryKey: 'q', key: 'q|2026-12-01|0', data: 'old' };

  it('keeps the list up while the same query is refetched for a new date', () => {
    expect(pickAnswer(res, 'q', 'q|2026-12-02|0', undefined)).toEqual({
      data: 'old',
      error: null,
      loading: false,
    });
  });

  it('loads when the query itself changed, and prefers a warm answer', () => {
    expect(pickAnswer(res, 'r', 'r|2026-12-01|0', undefined).loading).toBe(true);
    expect(pickAnswer(res, 'r', 'r|2026-12-01|0', 'warm').data).toBe('warm');
  });
});

describe('impact pref', () => {
  it('starts on All and keeps the choice', () => {
    expect(useCalendarPrefs.getState().impact).toBe('low');
    useCalendarPrefs.getState().setImpact('high');
    expect(useCalendarPrefs.getState().impact).toBe('high');
    useCalendarPrefs.getState().setImpact('low');
  });
});

describe('hasMacroGap', () => {
  const source = { id: 'bls', ok: true, updatedAt: at('2026-12-01T12:00:00Z') } as const;
  const gap = (coveredUntil: string | null, ok = true) =>
    hasMacroGap(response({ sources: [{ ...source, ok, coveredUntil }] }));

  it('is quiet when the schedule reaches the last day of the range', () => {
    expect(gap('2026-12-30')).toBe(false);
    expect(gap('2027-12-31')).toBe(false);
    expect(gap(null)).toBe(false);
  });

  it('flags a schedule one day short, or a failed source', () => {
    expect(gap('2026-12-29')).toBe(true);
    expect(gap('2027-12-31', false)).toBe(true);
  });
});

describe('MacroView', () => {
  const now = at('2026-12-10T15:00:00Z');
  const view = (over: Partial<MacroViewProps> = {}) =>
    renderToStaticMarkup(
      <MacroView
        data={response()}
        error={null}
        loading={false}
        nowSec={now}
        onRetry={vi.fn()}
        {...over}
      />,
    );

  it('shows a skeleton while loading', () => {
    const html = view({ data: undefined, loading: true });
    expect(html).toContain('aria-busy="true"');
    expect(html).not.toContain('Schedules:');
  });

  it('shows the error with a retry button', () => {
    const html = view({ data: undefined, error: 'boom' });
    expect(html).toContain('role="alert"');
    expect(html).toContain('boom');
    expect(html).toContain('>Retry<');
  });

  it('says the calendar is off, with no gap note', () => {
    const html = view({
      data: response({
        enabled: false,
        sources: [{ id: 'bls', ok: false, updatedAt: null, coveredUntil: null }],
      }),
    });
    expect(html).toContain('turned off on this server');
    expect(html).not.toContain('Schedules:');
    expect(html).not.toContain('macro-gap');
  });

  it('shows the empty state and the credit line', () => {
    const html = view();
    expect(html).toContain('data-testid="macro-empty"');
    expect(html).toContain('BEA, BLS, Census Bureau, Federal Reserve. Times are Eastern (ET).');
    expect(html).not.toContain('macro-gap');
  });

  it('lists rows with ET time, period and impact text, dimming past ones', () => {
    const html = view({
      data: response({
        items: [
          item('cpi', at('2026-12-10T13:30:00Z'), { period: 'November 2026' }),
          item('fomc', at('2026-12-10T19:00:00Z'), { impact: 'medium' }),
        ],
        sources: [{ id: 'fed', ok: false, updatedAt: null, coveredUntil: null }],
      }),
    });
    expect(html).toContain('>Today<');
    expect(html).toContain('title="8:30 AM ET">8:30 AM<');
    expect(html).toContain('title="2:00 PM ET">2:00 PM<');
    expect(html).toContain('>November 2026<');
    expect(html).toContain('title="CPI"');
    expect(html).toContain('>High</span>');
    expect(html).toContain('>Medium</span>');
    expect((html.match(/cal-mrow past/g) ?? []).length).toBe(1);
    expect(html).not.toContain('<button');
    expect(html).toContain('data-testid="macro-gap"');
  });
});
