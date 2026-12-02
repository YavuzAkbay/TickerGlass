import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../api/client';
import { deleteLocalSymbol, importBars, listLocalSymbols, unmappedHeaders } from './api';

function answer(body: unknown, status = 200) {
  const fetchImpl = vi.fn(async (_url: string, _init?: RequestInit) =>
    status === 204
      ? new Response(null, { status })
      : new Response(JSON.stringify(body), { status }),
  );
  vi.stubGlobal('fetch', fetchImpl);
  return fetchImpl;
}

afterEach(() => vi.unstubAllGlobals());

describe('local data api', () => {
  it('posts the CSV as text/csv with the parameters in the query', async () => {
    const f = answer({ symbol: 'LOCAL:ACME' });
    // What Windows may call a CSV file.
    const file = new Blob(['Date,Close\n'], { type: 'application/vnd.ms-excel' });
    await importBars(
      'LOCAL:ACME',
      file,
      { interval: '1d', timezone: 'Europe/Berlin', closeColumn: 'Last Px' },
      true,
    );
    const [url, init] = f.mock.calls[0]!;
    expect(url).toBe(
      '/api/local/symbols/LOCAL%3AACME/bars?interval=1d&timezone=Europe%2FBerlin&closeColumn=Last+Px&dryRun=true',
    );
    expect(init?.method).toBe('POST');
    expect((init?.headers as Record<string, string>)['Content-Type']).toBe('text/csv');
    expect(await (init?.body as Blob).text()).toBe('Date,Close\n');
  });

  it('lists and deletes', async () => {
    const list = answer([{ symbol: 'LOCAL:ACME' }]);
    expect(await listLocalSymbols()).toEqual([{ symbol: 'LOCAL:ACME' }]);
    expect(list.mock.calls[0]![0]).toBe('/api/local/symbols');
    const del = answer(null, 204);
    await deleteLocalSymbol('LOCAL:ACME');
    expect(del.mock.calls[0]![0]).toBe('/api/local/symbols/LOCAL%3AACME');
    expect(del.mock.calls[0]![1]?.method).toBe('DELETE');
  });

  it('refuses a list that is not one', async () => {
    answer({});
    await expect(listLocalSymbols()).rejects.toBeInstanceOf(ApiError);
  });

  it('reads the headers of a file that could not be mapped', () => {
    const body = { detail: 'no close column', headers: ['a', 'b'] };
    expect(unmappedHeaders(new ApiError('x', 422, body))).toEqual(['a', 'b']);
    expect(unmappedHeaders(new ApiError('x', 400, body))).toBeNull();
    expect(unmappedHeaders(new ApiError('x', 422, { detail: [] }))).toBeNull();
    expect(unmappedHeaders(new ApiError('x', 422, { detail: 'empty', headers: [] }))).toBeNull();
    expect(unmappedHeaders(new Error('x'))).toBeNull();
  });
});
