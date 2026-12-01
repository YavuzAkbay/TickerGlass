import { beforeEach, describe, expect, it, vi } from 'vitest';

const client = vi.hoisted(() => ({ requestJson: vi.fn() }));
vi.mock('../api/client', () => ({ requestJson: client.requestJson }));

import { cachedPeers, clearPeersCache, fetchPeers, PEERS_TTL_MS, type PeersResponse } from './api';

const res: PeersResponse = { symbol: 'AAA', sector: null, industry: null, basis: null, rows: [] };

beforeEach(() => {
  clearPeersCache();
  client.requestJson.mockReset();
});

describe('fetchPeers', () => {
  it('asks for the symbol with a limit and serves the next call from cache', async () => {
    client.requestJson.mockResolvedValue(res);
    expect(await fetchPeers('AAA')).toBe(res);
    expect(await fetchPeers('aaa')).toBe(res);
    expect(client.requestJson).toHaveBeenCalledTimes(1);
    expect(client.requestJson).toHaveBeenCalledWith('GET', '/peers/AAA', undefined, {
      query: { limit: 10 },
    });
  });

  it('expires the cached answer after the TTL', async () => {
    client.requestJson.mockResolvedValue(res);
    await fetchPeers('AAA');
    expect(cachedPeers('AAA', 10, Date.now() + PEERS_TTL_MS - 1000)).toBe(res);
    expect(cachedPeers('AAA', 10, Date.now() + PEERS_TTL_MS + 1000)).toBeUndefined();
  });

  it('does not cache a failure', async () => {
    client.requestJson.mockRejectedValueOnce(new Error('boom')).mockResolvedValueOnce(res);
    await expect(fetchPeers('AAA')).rejects.toThrow('boom');
    expect(await fetchPeers('AAA')).toBe(res);
  });
});
