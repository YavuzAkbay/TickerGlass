import { afterEach, describe, expect, it, vi } from 'vitest';
import { hasMacroGap, macroCache, macroQuery, type MacroResponse } from './macroApi';
import { useCalendarPrefs } from './prefs';
import { CALENDAR_TTL_MS, pickAnswer } from './requestCache';

const at = (iso: string) => Date.parse(iso) / 1000;

const response = (over: Partial<MacroResponse> = {}): MacroResponse => ({
  enabled: true,
  start: at('2026-12-01T05:00:00Z'),
  // Exclusive: New York midnight after Dec 30.
  end: at('2026-12-31T05:00:00Z'),
  items: [],
  sources: [{ id: 'bls', ok: true, updatedAt: null, coveredUntil: '2027-12-31' }],
  ...over,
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

describe('prefs', () => {
  it('starts on every impact level and keeps the choice', () => {
    expect(useCalendarPrefs.getState().impact).toBe('low');
    useCalendarPrefs.getState().setImpact('high');
    expect(useCalendarPrefs.getState().impact).toBe('high');
    useCalendarPrefs.getState().setImpact('low');
  });

  it('never turns the last event type off', () => {
    const { toggleType } = useCalendarPrefs.getState();
    toggleType('economic');
    toggleType('earnings');
    toggleType('dividend');
    expect(useCalendarPrefs.getState().types).toEqual(['dividend']);
    useCalendarPrefs.setState({ types: ['economic', 'earnings', 'dividend'] });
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
