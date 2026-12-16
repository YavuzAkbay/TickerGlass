import { afterEach, describe, expect, it, vi } from 'vitest';
import { createStore } from 'zustand/vanilla';
import type { ChartMarker } from '@tickerglass/engine';
import type { InsiderTrade, InsidersResponse } from '../api/insiders';
import { attachEvents, buildInsiderMarkers } from './attach';
import { invalidateInsiders } from '../symbolInfo/api';
import { DEFAULT_EVENT_PREFS, useEventPrefs } from './prefs';

const get = vi.fn<(symbol: string) => Promise<InsidersResponse>>();
vi.mock('../symbolInfo/api', async (orig) => ({
  ...(await orig<typeof import('../symbolInfo/api')>()),
  insidersCache: { get: (s: string) => get(s), clear: () => undefined },
}));
vi.mock('./api', () => ({ fetchEvents: () => Promise.resolve({}) }));

const tr = (over: Partial<InsiderTrade>): InsiderTrade => ({
  accession: 'a',
  filed: '2026-01-02',
  date: '2026-01-01',
  t: 1000,
  owner: 'Jane Doe',
  role: 'CEO',
  code: 'P',
  acquired: true,
  shares: 100,
  price: 10,
  value: 1000,
  owned_after: 500,
  derivative: false,
  url: null,
  ...over,
});

describe('buildInsiderMarkers', () => {
  it('draws a green B below the bar for net buying and a red S above for net selling', () => {
    const m = buildInsiderMarkers(
      [tr({ t: 1000 }), tr({ t: 2000, code: 'S', acquired: false, value: 5000, shares: 500 })],
      Infinity,
      1e10,
    );
    expect(m.map((x) => [x.id, x.text, x.position])).toEqual([
      ['insider-1000', 'B', 'belowBar'],
      ['insider-2000', 'S', 'aboveBar'],
    ]);
    expect(m[0]!.color).not.toBe(m[1]!.color);
    expect(m[0]!.tooltip).toBe('Insider buying · 1 trade · $1.00K');
  });

  it('aggregates a day to one marker with the net direction and the count', () => {
    const m = buildInsiderMarkers(
      [
        tr({ value: 1000 }),
        tr({ code: 'S', acquired: false, value: 4000, shares: 400 }),
        tr({ value: 500 }),
      ],
      Infinity,
      1e10,
    );
    expect(m).toHaveLength(1);
    expect(m[0]!.text).toBe('S');
    expect(m[0]!.tooltip).toContain('3 trades');
  });

  it('skips a day that nets to zero', () => {
    const m = buildInsiderMarkers([tr({}), tr({ code: 'S', acquired: false })], Infinity, 1e10);
    expect(m).toEqual([]);
  });

  it('ignores derivative and non-P/S rows', () => {
    const m = buildInsiderMarkers(
      [tr({ derivative: true }), tr({ code: 'A' }), tr({ code: 'M' }), tr({ code: 'F' })],
      Infinity,
      1e10,
    );
    expect(m).toEqual([]);
  });

  it('gates on the filing date but draws at the trade day', () => {
    // Traded 2026-01-01, filed 2026-01-03 (unix 1767398400).
    const rows = [tr({ t: 1767225600, filed: '2026-01-03' })];
    expect(buildInsiderMarkers(rows, 1767398400, 1e10)).toEqual([]);
    const m = buildInsiderMarkers(rows, 1767398401, 1e10);
    expect(m.map((x) => x.time)).toEqual([1767225600]);
  });

  it('respects the replay clock and future dates; empty input is fine', () => {
    const rows = [tr({ t: 1000, filed: '1970-01-01' }), tr({ t: 2000, filed: '1970-01-01' })];
    expect(buildInsiderMarkers(rows, 2000, 1e10).map((x) => x.id)).toEqual(['insider-1000']);
    expect(buildInsiderMarkers(rows, Infinity, 1500).map((x) => x.id)).toEqual(['insider-1000']);
    expect(buildInsiderMarkers(null)).toEqual([]);
    expect(buildInsiderMarkers(undefined)).toEqual([]);
  });
});

describe('attachEvents insider group', () => {
  afterEach(() => {
    useEventPrefs.setState(DEFAULT_EVENT_PREFS);
    get.mockReset();
  });
  const flush = () => new Promise((r) => setTimeout(r, 0));
  const setup = (symbol: string) => {
    const calls: ChartMarker[][] = [];
    const chart = {
      setMarkers: (g: string, m: ChartMarker[]) => {
        if (g === 'insiders') calls.push(m);
      },
    };
    const view = createStore(() => ({ symbol }));
    const off = attachEvents({ id: 'c', chart, view } as unknown as Parameters<
      typeof attachEvents
    >[0]);
    return { calls, view, off };
  };
  const ok = (): InsidersResponse => ({
    symbol: 'AAPL',
    status: 'ok',
    trades: [tr({ t: 1000 })],
  });

  it('fetches only when the pref is on, and clears when it goes off', async () => {
    get.mockResolvedValue(ok());
    const { calls, off } = setup('AAPL');
    await flush();
    expect(get).not.toHaveBeenCalled();
    useEventPrefs.getState().set({ insiders: true });
    await flush();
    expect(get).toHaveBeenCalledWith('AAPL');
    expect(calls.at(-1)).toHaveLength(1);
    useEventPrefs.getState().set({ insiders: false });
    expect(calls.at(-1)).toEqual([]);
    off();
  });

  it('reloads when the insider data is invalidated (SEC config changed)', async () => {
    useEventPrefs.getState().set({ insiders: true });
    get.mockResolvedValueOnce({ symbol: 'AAPL', status: 'not_configured' });
    const { calls, off } = setup('AAPL');
    await flush();
    expect(calls.at(-1)).toEqual([]);
    get.mockResolvedValueOnce(ok());
    invalidateInsiders();
    await flush();
    expect(get).toHaveBeenCalledTimes(2);
    expect(calls.at(-1)).toHaveLength(1);
    off();
  });

  it('shows nothing for a non-ok status and clears on symbol change', async () => {
    useEventPrefs.getState().set({ insiders: true });
    get.mockResolvedValueOnce({ symbol: 'SAP.DE', status: 'unsupported', trades: [] });
    const { calls, view, off } = setup('SAP.DE');
    await flush();
    expect(calls.at(-1)).toEqual([]);
    get.mockResolvedValueOnce(ok());
    view.setState({ symbol: 'AAPL' });
    await flush();
    expect(calls.at(-1)).toHaveLength(1);
    view.setState({ symbol: 'AAPL/MSFT' });
    expect(calls.at(-1)).toEqual([]);
    off();
  });
});
