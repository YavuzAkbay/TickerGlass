import { beforeEach, describe, expect, it, vi } from 'vitest';

const downloadBlob = vi.fn();
const toast = vi.fn();
vi.mock('../persist/layouts', () => ({ downloadBlob: (...a: unknown[]) => downloadBlob(...a) }));
vi.mock('../ui/Toast', () => ({ toast: (...a: unknown[]) => toast(...a) }));
vi.mock('../store/chart', () => ({
  getChart: () => ({
    getSymbol: () => 'AAPL',
    getInterval: () => '1d',
    timezone: 'UTC',
  }),
  useChartStore: { getState: () => ({ sessions: new Map() }) },
}));
vi.mock('../chart/exportData', () => ({
  buildTable: () => ({ n: 3 }),
  dataFilename: () => 'AAPL_1d.csv',
  exportInputFromChart: () => ({}),
  isIntradayInterval: () => false,
  makeTimeFormatter: () => () => '',
  toCsv: () => 'a,b',
}));

beforeEach(() => {
  downloadBlob.mockReset();
  toast.mockReset();
});

describe('exportChartData result handling', () => {
  it('toasts success only when the file was saved', async () => {
    const { exportChartData } = await import('./core');
    downloadBlob.mockResolvedValue('saved');
    await exportChartData('csv');
    expect(toast).toHaveBeenCalledTimes(1);
    expect(toast.mock.calls[0]![0]).toMatch(/^Exported 3 bars/);
    expect(toast.mock.calls[0]![1]).toBe('success');
  });

  it('says nothing when the user cancels the save dialog', async () => {
    const { exportChartData } = await import('./core');
    downloadBlob.mockResolvedValue('cancelled');
    await exportChartData('csv');
    expect(toast).not.toHaveBeenCalled();
  });

  it('says nothing more when the save failed (downloadBlob already showed the error)', async () => {
    const { exportChartData } = await import('./core');
    downloadBlob.mockResolvedValue('failed');
    await exportChartData('csv');
    expect(toast).not.toHaveBeenCalled();
  });
});
