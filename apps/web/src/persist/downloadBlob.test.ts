import { beforeEach, describe, expect, it, vi } from 'vitest';

const saveFile = vi.fn();
const toast = vi.fn();
vi.mock('../desktop/save', () => ({ saveFile: (...a: unknown[]) => saveFile(...a) }));
vi.mock('../ui/Toast', () => ({ toast: (...a: unknown[]) => toast(...a) }));

beforeEach(() => {
  saveFile.mockReset();
  toast.mockReset();
});

describe('downloadBlob', () => {
  it('resolves saved / cancelled without a toast', async () => {
    const { downloadBlob } = await import('./layouts');
    saveFile.mockResolvedValueOnce('saved');
    expect(await downloadBlob(new Blob(['x']), 'a.txt')).toBe('saved');
    saveFile.mockResolvedValueOnce('cancelled');
    expect(await downloadBlob(new Blob(['x']), 'a.txt')).toBe('cancelled');
    expect(toast).not.toHaveBeenCalled();
  });

  it('shows one error toast and resolves failed when saving throws', async () => {
    const { downloadBlob } = await import('./layouts');
    saveFile.mockRejectedValue('busy');
    expect(await downloadBlob(new Blob(['x']), 'a.txt')).toBe('failed');
    expect(toast).toHaveBeenCalledTimes(1);
    expect(toast.mock.calls[0]![0]).toContain('Could not save a.txt');
    expect(toast.mock.calls[0]![1]).toBe('error');
  });

  it('downloadJson passes the result through', async () => {
    const { downloadJson } = await import('./layouts');
    saveFile.mockResolvedValue('cancelled');
    expect(await downloadJson({ a: 1 }, 'a.json')).toBe('cancelled');
  });
});
