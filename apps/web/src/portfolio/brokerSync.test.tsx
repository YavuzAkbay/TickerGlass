import type { ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { BrokerConnection, SyncResult } from '../api/brokers';

const api = vi.hoisted(() => ({
  syncBroker: vi.fn(),
  listBrokers: vi.fn(),
  createBroker: vi.fn(),
  updateBroker: vi.fn(),
  deleteBroker: vi.fn(),
}));
vi.mock('../api/brokers', () => api);
const store = vi.hoisted(() => ({ reloadTransactions: vi.fn(), undoImportBatch: vi.fn() }));
vi.mock('./store', () => store);
const toasts = vi.hoisted(() => ({
  toast: vi.fn(),
  actionToast: vi.fn().mockReturnValue(7),
  dismissToast: vi.fn(),
}));
vi.mock('../ui/Toast', () => toasts);
vi.mock('../ui/Modal', () => ({
  Modal: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
}));

import { BrokerSyncDialog } from './BrokerSyncDialog';
import {
  buildCreate,
  EMPTY_ADD,
  resultLine,
  resultToast,
  runSync,
  unsupportedText,
  withoutSecrets,
} from './brokerSync';

const res = (o: Partial<SyncResult> = {}): SyncResult => ({
  batch: 'b1',
  created: 3,
  skipped: 2,
  unsupported: { short: 2, SPLIT: 1 },
  fetched: 8,
  dryRun: false,
  ...o,
});

beforeEach(() => vi.clearAllMocks());

describe('buildCreate', () => {
  it('builds the Alpaca body', () => {
    expect(
      buildCreate({ ...EMPTY_ADD, keyId: ' K ', secretKey: 'S', paper: true, label: 'Main' }),
    ).toEqual({
      body: {
        broker: 'alpaca',
        label: 'Main',
        config: { paper: true },
        credentials: { keyId: 'K', secretKey: 'S' },
      },
    });
  });
  it('builds the IBKR body and validates the query id', () => {
    const f = { ...EMPTY_ADD, broker: 'ibkr' as const, token: 'T', queryId: '123' };
    expect(buildCreate(f)).toEqual({
      body: {
        broker: 'ibkr',
        label: 'IBKR Flex',
        config: { queryId: '123' },
        credentials: { token: 'T' },
      },
    });
    expect(buildCreate({ ...f, queryId: '12a' })).toHaveProperty('error');
    expect(buildCreate(EMPTY_ADD)).toHaveProperty('error');
  });
});

describe('result text', () => {
  it('lists unsupported reasons', () => {
    expect(unsupportedText({ short: 2, SPLIT: 1, none: 0 })).toBe('short: 2, SPLIT: 1');
    expect(resultLine(res())).toContain('Not imported: short: 2, SPLIT: 1');
    expect(resultLine(res({ dryRun: true, unsupported: {} }))).toBe(
      'Preview: 3 would be added, 2 already there (8 fetched).',
    );
    expect(resultLine(res({ truncated: true, unsupported: {} }))).toContain(
      'More history left, sync again.',
    );
    expect(resultToast(res())).toBe('3 added, 2 already there, 3 skipped');
  });
});

describe('withoutSecrets', () => {
  it('keeps non-secret fields', () => {
    expect(
      withoutSecrets({ ...EMPTY_ADD, keyId: 'K', secretKey: 'S', token: 'T', queryId: '1' }),
    ).toMatchObject({ keyId: 'K', queryId: '1', secretKey: '', token: '' });
  });
});

describe('runSync', () => {
  it('dry run changes nothing', async () => {
    api.syncBroker.mockResolvedValue(res({ dryRun: true, batch: null }));
    await runSync('p', 'c', true);
    expect(api.syncBroker).toHaveBeenCalledWith('p', 'c', true);
    expect(store.reloadTransactions).not.toHaveBeenCalled();
    expect(toasts.actionToast).not.toHaveBeenCalled();
  });

  it('reloads, toasts, and undo calls undoImportBatch', async () => {
    api.syncBroker.mockResolvedValue(res());
    store.undoImportBatch.mockResolvedValue(3);
    const onUndone = vi.fn();
    await runSync('p', 'c', false, onUndone);
    expect(store.reloadTransactions).toHaveBeenCalledWith('p');
    const [msg, actions] = toasts.actionToast.mock.calls[0] as [
      string,
      { label: string; run: () => void }[],
    ];
    expect(msg).toBe('3 added, 2 already there, 3 skipped');
    actions[0]?.run();
    expect(store.undoImportBatch).toHaveBeenCalledWith('p', 'b1');
    expect(toasts.dismissToast).toHaveBeenCalledWith(7);
    await vi.waitFor(() => expect(onUndone).toHaveBeenCalled());
  });

  it('does not reload when nothing was created', async () => {
    api.syncBroker.mockResolvedValue(res({ created: 0, batch: null }));
    await runSync('p', 'c', false);
    expect(store.reloadTransactions).not.toHaveBeenCalled();
  });

  it('propagates the server detail', async () => {
    api.syncBroker.mockRejectedValue(new Error('Too soon'));
    await expect(runSync('p', 'c', false)).rejects.toThrow('Too soon');
  });
});

describe('BrokerSyncDialog', () => {
  it('renders its first frame (connections load in an effect)', () => {
    api.listBrokers.mockResolvedValue({ connections: [] as BrokerConnection[], autoSyncHours: 6 });
    const html = renderToStaticMarkup(
      <BrokerSyncDialog portfolio={{ id: 'p' } as never} onClose={() => undefined} />,
    );
    expect(html).toContain('Loading');
    expect(html).toContain('Add connection');
  });
});
