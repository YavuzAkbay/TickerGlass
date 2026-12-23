import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  deleteConversation,
  deleteConversationsBySymbol,
  getConversation,
  listConversations,
  patchConversation,
  putConversation,
} from './conversationsApi';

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

describe('conversations client', () => {
  it('lists with the symbol filter and limit', async () => {
    const f = reply(200, { items: [{ id: 'a' }] });
    expect(await listConversations({ symbol: 'BRK.B', limit: 50 })).toEqual({
      items: [{ id: 'a' }],
    });
    expect(call(f).url).toBe('/api/ai/conversations?symbol=BRK.B&limit=50');
  });

  it('lists everything without a query', async () => {
    const f = reply(200, { items: [] });
    await listConversations();
    expect(call(f).url).toBe('/api/ai/conversations');
  });

  it('gets, puts, patches and deletes on the right routes', async () => {
    let f = reply(200, { id: 'a b', messages: [] });
    await getConversation('a b');
    expect(call(f)).toMatchObject({ url: '/api/ai/conversations/a%20b', method: 'GET' });

    f = reply(200, { id: 'a' });
    const body = { symbol: 'AAPL', title: 'Hi', messages: [] };
    await putConversation('a', body);
    expect(call(f)).toMatchObject({ url: '/api/ai/conversations/a', method: 'PUT', body });

    f = reply(200, { id: 'a' });
    await patchConversation('a', { title: 'New' });
    expect(call(f)).toMatchObject({ method: 'PATCH', body: { title: 'New' } });

    f = reply(204);
    await deleteConversation('a');
    expect(call(f)).toMatchObject({ url: '/api/ai/conversations/a', method: 'DELETE' });

    f = reply(204);
    await deleteConversationsBySymbol('AAPL');
    expect(call(f)).toMatchObject({ url: '/api/ai/conversations?symbol=AAPL', method: 'DELETE' });
  });

  it('rejects with the server detail', async () => {
    reply(413, { detail: 'too big' });
    await expect(putConversation('a', { symbol: 'X', title: 't', messages: [] })).rejects.toThrow(
      'too big',
    );
  });
});
