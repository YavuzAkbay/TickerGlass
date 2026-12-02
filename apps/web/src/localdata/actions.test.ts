import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../api/client';
import { translate } from '../i18n';
import { deleteFlow, importFlow, previewFlow } from './actions';
import type { LocalSymbol } from './api';

const requestJson = vi.hoisted(() => vi.fn());
const confirmDialog = vi.hoisted(() => vi.fn());
const toast = vi.hoisted(() => vi.fn());
const refreshLocalSymbol = vi.hoisted(() => vi.fn());
vi.mock('../api/client', async (orig) => ({
  ...(await orig<typeof import('../api/client')>()),
  requestJson,
}));
vi.mock('../ui/Prompt', () => ({ confirmDialog }));
vi.mock('../ui/Toast', () => ({ toast }));
vi.mock('./refresh', () => ({ refreshLocalSymbol }));

const t = (key: Parameters<typeof translate>[1], params?: Record<string, string | number>) =>
  translate('en', key, params);
const file = new Blob(['Date,Close\n']);
const params = { interval: '1d' };
const item: LocalSymbol = {
  symbol: 'LOCAL:ACME',
  name: 'Acme',
  type: 'equity',
  currency: 'USD',
  timezone: 'UTC',
  updatedAt: 0,
  series: [],
};

beforeEach(() => {
  vi.resetAllMocks();
});

describe('preview', () => {
  it('writes nothing and refreshes nothing', async () => {
    requestJson.mockResolvedValue({ bars: 3, dryRun: true });
    expect(await previewFlow(t, 'LOCAL:ACME', file, params)).toMatchObject({ kind: 'ok' });
    expect(requestJson.mock.calls[0]![3]).toMatchObject({ query: { dryRun: true } });
    expect(refreshLocalSymbol).not.toHaveBeenCalled();
  });

  it('asks for a mapping when the server could not read the file', async () => {
    requestJson.mockRejectedValue(
      new ApiError('no close column', 422, { detail: 'no close column', headers: ['x'] }),
    );
    expect(await previewFlow(t, 'LOCAL:ACME', file, params)).toEqual({
      kind: 'mapping',
      message: 'no close column',
      headers: ['x'],
    });
  });

  it('puts other failures into words', async () => {
    requestJson.mockRejectedValueOnce(new ApiError('413 Request Entity Too Large', 413));
    expect(await previewFlow(t, 'LOCAL:ACME', file, params)).toEqual({
      kind: 'error',
      message: t('local.error.tooLargeServer'),
    });
    const limit = 'imported data is limited to 5000000 bars';
    requestJson.mockRejectedValueOnce(new ApiError(limit, 413, { detail: limit, headers: [] }));
    expect(await previewFlow(t, 'LOCAL:ACME', file, params)).toEqual({
      kind: 'error',
      message: limit,
    });
    requestJson.mockRejectedValueOnce(new ApiError('too many rows', 422, { detail: 'x' }));
    expect(await previewFlow(t, 'LOCAL:ACME', file, params)).toEqual({
      kind: 'error',
      message: 'too many rows',
    });
  });
});

describe('import', () => {
  it('imports, refreshes the symbol and says so', async () => {
    requestJson.mockResolvedValue({ bars: 3, dryRun: false });
    expect(await importFlow(t, 'LOCAL:ACME', file, params)).toMatchObject({ kind: 'ok' });
    expect(requestJson.mock.calls[0]![3]).toMatchObject({ query: { dryRun: false } });
    expect(refreshLocalSymbol).toHaveBeenCalledWith('LOCAL:ACME');
    expect(toast).toHaveBeenCalledWith('Imported 3 bars into LOCAL:ACME', 'success');
  });

  it('keeps the caches on a refusal, drops them when the answer was lost', async () => {
    requestJson.mockRejectedValueOnce(new ApiError('limit reached', 409));
    await importFlow(t, 'LOCAL:ACME', file, params);
    expect(refreshLocalSymbol).not.toHaveBeenCalled();
    requestJson.mockRejectedValueOnce(new ApiError('Network error', 0));
    await importFlow(t, 'LOCAL:ACME', file, params);
    expect(refreshLocalSymbol).toHaveBeenCalledWith('LOCAL:ACME');
    expect(toast).not.toHaveBeenCalled();
  });
});

describe('delete', () => {
  it('does nothing without a confirmation', async () => {
    confirmDialog.mockResolvedValue(false);
    expect(await deleteFlow(t, item)).toBe(false);
    expect(confirmDialog.mock.calls[0]![0]).toMatchObject({ danger: true, okLabel: 'Delete' });
    expect(requestJson).not.toHaveBeenCalled();
  });

  it('deletes and refreshes', async () => {
    confirmDialog.mockResolvedValue(true);
    requestJson.mockResolvedValue(undefined);
    expect(await deleteFlow(t, item)).toBe(true);
    expect(requestJson).toHaveBeenCalledWith('DELETE', '/local/symbols/LOCAL%3AACME');
    expect(refreshLocalSymbol).toHaveBeenCalledWith('LOCAL:ACME');
  });

  it('reports a failure', async () => {
    confirmDialog.mockResolvedValue(true);
    requestJson.mockRejectedValue(new ApiError('forbidden', 403));
    expect(await deleteFlow(t, item)).toBe(false);
    expect(toast).toHaveBeenCalledWith('Could not delete LOCAL:ACME: forbidden', 'error', 6000);
    expect(refreshLocalSymbol).not.toHaveBeenCalled();
  });
});
