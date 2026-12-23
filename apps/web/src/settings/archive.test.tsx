import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../api/client';
import type { ArchiveSeries, ArchiveStatus } from '../api/server';
import { translate } from '../i18n';
import { deleteArchiveFlow, groupSeries, limitOptions } from './archiveModel';
import { ArchiveView } from './ArchiveSection';

const requestJson = vi.hoisted(() => vi.fn());
const confirmDialog = vi.hoisted(() => vi.fn());
const toast = vi.hoisted(() => vi.fn());
vi.mock('../api/client', async (orig) => ({
  ...(await orig<typeof import('../api/client')>()),
  requestJson,
}));
vi.mock('../ui/Prompt', () => ({ confirmDialog }));
vi.mock('../ui/Toast', () => ({ toast }));

const t = (key: Parameters<typeof translate>[1], params?: Record<string, string | number>) =>
  translate('en', key, params);

const series: ArchiveSeries = {
  source: 'yahoo',
  symbol: 'AAPL',
  interval: '5m',
  prepost: false,
  bars: 1200,
  from: 86_400,
  to: 172_800,
};
const status: ArchiveStatus = {
  enabled: true,
  rows: 1500,
  maxRows: 20_000_000,
  full: false,
  series: [series, { ...series, prepost: true, bars: 300, from: 0, to: 90_000 }],
};

const view = (over: Partial<ArchiveStatus> | null = {}, error: string | null = null): string =>
  renderToStaticMarkup(
    <ArchiveView
      t={t}
      status={over && { ...status, ...over }}
      error={error}
      busy={false}
      onRetry={() => undefined}
      onSave={() => undefined}
      onDelete={() => undefined}
    />,
  );

beforeEach(() => {
  vi.resetAllMocks();
});

describe('groupSeries', () => {
  it('joins the regular and extended-hours series', () => {
    expect(groupSeries(status.series)).toEqual([
      { source: 'yahoo', symbol: 'AAPL', interval: '5m', bars: 1500, from: 0, to: 172_800 },
    ]);
    expect(groupSeries([series, { ...series, source: 'demo' }])).toHaveLength(2);
  });
});

describe('ArchiveView', () => {
  it('shows the size, the series and the delete buttons', () => {
    const html = view();
    expect(html).toContain('1,500 of 20,000,000');
    expect(html).toContain('5m: 1,500 bars, 1970-01-01');
    expect(html).toContain('Delete the archived 5m bars of AAPL (yahoo)');
    expect(html).toContain(t('arch.deleteAll'));
    expect(html).not.toContain(t('arch.full'));
  });

  it('says when the archive is full', () => {
    expect(view({ full: true })).toContain(t('arch.full'));
  });

  it('off and empty: a switch to turn it on, nothing to delete', () => {
    const html = view({ enabled: false, rows: 0, series: [] });
    expect(html).toContain('role="switch"');
    expect(html).toContain(t('arch.offNote'));
    expect(html).not.toMatch(/[A-Z]+_[A-Z]+/);
    expect(html).not.toContain(t('arch.offStored'));
    expect(html).not.toContain(t('arch.deleteAll'));
  });

  it('off with stored bars: they can still be deleted', () => {
    const html = view({ enabled: false });
    expect(html).toContain(t('arch.offStored'));
    expect(html).toContain(t('arch.deleteAll'));
  });

  it('shows a loading mark and a load failure', () => {
    expect(view(null)).toContain('aria-busy="true"');
    expect(view(null, 'admin only')).toContain('admin only');
  });
});

describe('limitOptions', () => {
  it('names the size and keeps a limit that is not in the list', () => {
    expect(limitOptions(t, 20_000_000)).toHaveLength(5);
    expect(limitOptions(t, 20_000_000)[1]!.label).toBe('20 million bars (about 1.6 GB)');
    expect(limitOptions(t, 1_000)[0]).toEqual({ value: 1_000, label: '1,000 bars (about 1 MB)' });
  });
});

describe('deleteArchiveFlow', () => {
  const group = groupSeries(status.series)[0]!;

  it('does nothing when not confirmed', async () => {
    confirmDialog.mockResolvedValue(false);
    expect(await deleteArchiveFlow(t, group, 1500)).toBe(false);
    expect(requestJson).not.toHaveBeenCalled();
  });

  it('deletes one series by its filters', async () => {
    confirmDialog.mockResolvedValue(true);
    requestJson.mockResolvedValue({ deleted: 1500 });
    expect(await deleteArchiveFlow(t, group, 1500)).toBe(true);
    expect(requestJson).toHaveBeenCalledWith('DELETE', '/server/archive', undefined, {
      query: { source: 'yahoo', symbol: 'AAPL', interval: '5m' },
    });
    expect(toast).toHaveBeenCalledWith(t('arch.deleted', { count: '1,500' }), 'success');
  });

  it('deletes everything without filters', async () => {
    confirmDialog.mockResolvedValue(true);
    requestJson.mockResolvedValue({ deleted: 2 });
    await deleteArchiveFlow(t, null, 2);
    expect(confirmDialog.mock.calls[0]![0]).toMatchObject({ danger: true });
    expect(requestJson.mock.calls[0]![3]).toEqual({ query: {} });
  });

  it('reports a failure and asks for a reload', async () => {
    confirmDialog.mockResolvedValue(true);
    requestJson.mockRejectedValue(new ApiError('database is locked', 500));
    expect(await deleteArchiveFlow(t, group, 1500)).toBe(true);
    expect(toast).toHaveBeenCalledWith(
      t('arch.deleteFail', { error: 'database is locked' }),
      'error',
      6000,
    );
  });
});
