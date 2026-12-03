import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearJsonCache } from '../api/client';
import { FULL_CAPABILITIES, resetProviderStore, useProviderStore } from '../api/provider';
import { clearOptionsTermCache, type OptionsTermResponse } from '../options/api';
import { loadOptionsTerm, optionsTermOf } from './options';

let calls: string[] = [];
let status = 200;
let body: unknown;

const response: OptionsTermResponse = {
  symbol: 'SPY',
  spot: 740,
  asOf: 1_700_000_000,
  horizonDays: 30,
  partial: false,
  expiries: [
    {
      expiry: '2026-12-18',
      t: 1_700_700_000,
      daysToExpiry: 8,
      atmIv: 0.18,
      expectedMove: 20,
      expectedMovePct: 2.7,
      upper: 760,
      lower: 720,
    },
    {
      expiry: '2026-12-11',
      t: 1_700_300_000,
      daysToExpiry: 3,
      atmIv: 0.2,
      expectedMove: 12,
      expectedMovePct: 1.6,
      upper: 752,
      lower: 728,
    },
    {
      expiry: '2026-12-25',
      t: 1_701_000_000,
      daysToExpiry: 12,
      atmIv: 0,
      expectedMove: 0,
      expectedMovePct: 0,
      upper: 740,
      lower: 740,
    },
  ],
  failed: [],
  skipped: [],
};

beforeEach(() => {
  calls = [];
  status = 200;
  body = response;
  vi.stubGlobal('fetch', (url: string) => {
    calls.push(url);
    return Promise.resolve(
      new Response(JSON.stringify(status === 200 ? body : { detail: 'no' }), { status }),
    );
  });
  clearJsonCache();
  clearOptionsTermCache();
  resetProviderStore();
});

afterEach(() => vi.unstubAllGlobals());

describe('optionsTermOf', () => {
  it('keeps usable expiries, soonest first, as runtime points', () => {
    expect(optionsTermOf(response)).toEqual({
      asOf: 1_700_000_000,
      spot: 740,
      horizonDays: 30,
      expiries: [
        { t: 1_700_300_000, days: 3, iv: 0.2 },
        { t: 1_700_700_000, days: 8, iv: 0.18 },
      ],
      // The 0% expiry is counted as unusable.
      skipped: 1,
    });
  });

  it('counts expiries the API skipped or failed to fetch, and omits the count when none', () => {
    const usable = response.expiries.slice(0, 2);
    expect(optionsTermOf({ ...response, expiries: usable })).not.toHaveProperty('skipped');
    expect(
      optionsTermOf({
        ...response,
        expiries: usable,
        skipped: ['2026-12-25'],
        failed: [{ expiry: '2027-01-01', reason: 'down' }],
      }).skipped,
    ).toBe(2);
    // Chains without a usable volatility: nothing left, but something was listed.
    const none = optionsTermOf({ ...response, expiries: [], skipped: ['2026-12-11'] });
    expect(none.expiries).toEqual([]);
    expect(none.skipped).toBe(1);
  });
});

describe('loadOptionsTerm', () => {
  it('fetches the term structure and passes the partial flag on', async () => {
    const out = await loadOptionsTerm('SPY', 30);
    expect(calls).toEqual(['/api/options/SPY/term?horizonDays=30']);
    expect(out.partial).toBe(false);
    expect(out.data.expiries).toHaveLength(2);
    clearOptionsTermCache();
    body = { ...response, partial: true };
    expect((await loadOptionsTerm('SPY', 30)).partial).toBe(true);
  });

  it('rejects with a clear message, without a request, when the provider has no options', async () => {
    useProviderStore.setState({
      name: 'Twelve Data',
      capabilities: { ...FULL_CAPABILITIES, options: false },
    });
    await expect(loadOptionsTerm('SPY', 30)).rejects.toThrow(
      'Options data is not available from Twelve Data',
    );
    expect(calls).toEqual([]);
  });

  it('turns a 501 into the same message and a 404 into "No listed options"', async () => {
    status = 501;
    useProviderStore.setState({ name: 'Yahoo' });
    await expect(loadOptionsTerm('SPY', 30)).rejects.toThrow(
      'Options data is not available from Yahoo',
    );
    status = 404;
    await expect(loadOptionsTerm('SPY', 30)).rejects.toThrow('No listed options');
  });

  it('passes other failures through', async () => {
    status = 503;
    await expect(loadOptionsTerm('SPY', 30)).rejects.toThrow();
  });
});
