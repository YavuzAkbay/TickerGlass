import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from './client';
import { createBroker, deleteBroker, listBrokers, syncBroker, updateBroker } from './brokers';

function reply(status: number, body?: unknown) {
  const f = vi.fn().mockResolvedValue(
    new Response(body === undefined ? null : JSON.stringify(body), {
      status,
      headers: { 'content-type': 'application/json' },
    }),
  );
  vi.stubGlobal('fetch', f);
  return f;
}
const call = (f: ReturnType<typeof vi.fn>) => {
  const [url, init] = f.mock.calls[0] as [string, RequestInit];
  return {
    url,
    method: init.method,
    body: init.body ? JSON.parse(init.body as string) : undefined,
  };
};

afterEach(() => vi.unstubAllGlobals());

describe('brokers client', () => {
  it('lists connections from the envelope', async () => {
    const f = reply(200, { connections: [{ id: 'c1' }], autoSyncHours: 0 });
    expect(await listBrokers('p 1')).toEqual({ connections: [{ id: 'c1' }], autoSyncHours: 0 });
    expect(call(f).url).toBe('/api/portfolios/p%201/brokers');
  });

  it('posts, patches, syncs and deletes on the right routes', async () => {
    let f = reply(201, { id: 'c1' });
    await createBroker('p', {
      broker: 'ibkr',
      label: 'x',
      config: { queryId: '1' },
      credentials: { token: 't' },
    });
    expect(call(f)).toMatchObject({ url: '/api/portfolios/p/brokers', method: 'POST' });
    f = reply(200, { id: 'c1' });
    await updateBroker('p', 'c1', { autoSync: true });
    expect(call(f)).toMatchObject({
      url: '/api/portfolios/p/brokers/c1',
      method: 'PATCH',
      body: { autoSync: true },
    });
    f = reply(200, { created: 0 });
    await syncBroker('p', 'c1', true);
    expect(call(f)).toMatchObject({
      url: '/api/portfolios/p/brokers/c1/sync',
      method: 'POST',
      body: { dryRun: true },
    });
    f = reply(204);
    await deleteBroker('p', 'c1');
    expect(call(f).method).toBe('DELETE');
  });

  it.each([409, 422, 429, 502, 503])('surfaces the detail string of a %i', async (status) => {
    reply(status, { detail: 'Broker said no' });
    const e = await syncBroker('p', 'c').catch((x: unknown) => x);
    expect(e).toBeInstanceOf(ApiError);
    expect((e as ApiError).message).toBe('Broker said no');
    expect((e as ApiError).status).toBe(status);
  });
});
