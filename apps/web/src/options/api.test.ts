import { beforeEach, describe, expect, it, vi } from 'vitest';

const client = vi.hoisted(() => ({ requestJson: vi.fn() }));
vi.mock('../api/client', () => ({ requestJson: client.requestJson }));

import {
  cachedOptions,
  clearOptionsCache,
  clearOptionsTermCache,
  fetchOptions,
  fetchOptionsTerm,
  OPTIONS_TTL_MS,
  type OptionsResponse,
  type OptionsTermResponse,
} from './api';

const res: OptionsResponse = {
  symbol: 'AAA',
  currency: 'USD',
  spot: 100,
  expiries: ['2026-12-18'],
  expiry: '2026-12-18',
  calls: [],
  puts: [],
  summary: {
    daysToExpiry: 17,
    atmStrike: 100,
    atmIv: 0.25,
    expectedMove: 4,
    expectedMovePct: 4,
    upper: 104,
    lower: 96,
    straddle: 5,
    putCallVolume: 0.8,
    putCallOi: 1.1,
  },
};

beforeEach(() => {
  clearOptionsCache();
  clearOptionsTermCache();
  client.requestJson.mockReset();
});

describe('fetchOptions', () => {
  it('asks for the symbol without an expiry and serves the next call from cache', async () => {
    client.requestJson.mockResolvedValue(res);
    expect(await fetchOptions('AAA')).toBe(res);
    expect(await fetchOptions('aaa')).toBe(res);
    expect(client.requestJson).toHaveBeenCalledTimes(1);
    expect(client.requestJson).toHaveBeenCalledWith('GET', '/options/AAA', undefined, {});
  });

  it('sends the expiry and caches it apart from the default', async () => {
    client.requestJson.mockResolvedValue(res);
    await fetchOptions('AAA');
    await fetchOptions('AAA', '2026-12-18');
    expect(client.requestJson).toHaveBeenCalledTimes(2);
    expect(client.requestJson).toHaveBeenLastCalledWith('GET', '/options/AAA', undefined, {
      query: { expiry: '2026-12-18' },
    });
  });

  it('expires the cached answer after the TTL', async () => {
    client.requestJson.mockResolvedValue(res);
    await fetchOptions('AAA');
    expect(cachedOptions('AAA', undefined, Date.now() + OPTIONS_TTL_MS - 1000)).toBe(res);
    expect(cachedOptions('AAA', undefined, Date.now() + OPTIONS_TTL_MS + 1000)).toBeUndefined();
  });

  it('does not cache a failure', async () => {
    client.requestJson.mockRejectedValueOnce(new Error('boom')).mockResolvedValueOnce(res);
    await expect(fetchOptions('AAA')).rejects.toThrow('boom');
    expect(await fetchOptions('AAA')).toBe(res);
  });
});

describe('fetchOptionsTerm', () => {
  const term: OptionsTermResponse = {
    symbol: 'AAA',
    spot: 100,
    asOf: 1_700_000_000,
    horizonDays: 30,
    partial: false,
    expiries: [
      {
        expiry: '2026-12-18',
        t: 1_700_500_000,
        daysToExpiry: 17,
        atmIv: 0.25,
        expectedMove: 4,
        expectedMovePct: 4,
        upper: 104,
        lower: 96,
      },
    ],
    failed: [],
    skipped: [],
  };

  it('asks for the horizon, caches a complete answer apart per horizon', async () => {
    client.requestJson.mockResolvedValue(term);
    expect(await fetchOptionsTerm('aaa', 30)).toBe(term);
    expect(await fetchOptionsTerm('AAA', 30)).toBe(term);
    expect(client.requestJson).toHaveBeenCalledTimes(1);
    expect(client.requestJson).toHaveBeenCalledWith('GET', '/options/aaa/term', undefined, {
      query: { horizonDays: 30 },
    });
    await fetchOptionsTerm('AAA', 90);
    expect(client.requestJson).toHaveBeenCalledTimes(2);
  });

  it('shares one request between concurrent callers', async () => {
    client.requestJson.mockResolvedValue(term);
    const [a, b] = await Promise.all([fetchOptionsTerm('AAA', 30), fetchOptionsTerm('AAA', 30)]);
    expect(a).toBe(b);
    expect(client.requestJson).toHaveBeenCalledTimes(1);
  });

  it('never caches a failure or a partial answer', async () => {
    const partial = { ...term, partial: true, failed: [{ expiry: '2026-12-25', reason: 'x' }] };
    client.requestJson
      .mockRejectedValueOnce(new Error('boom'))
      .mockResolvedValueOnce(partial)
      .mockResolvedValue(term);
    await expect(fetchOptionsTerm('AAA', 30)).rejects.toThrow('boom');
    expect(await fetchOptionsTerm('AAA', 30)).toBe(partial);
    expect(await fetchOptionsTerm('AAA', 30)).toBe(term);
    expect(await fetchOptionsTerm('AAA', 30)).toBe(term);
    expect(client.requestJson).toHaveBeenCalledTimes(3);
  });
});
