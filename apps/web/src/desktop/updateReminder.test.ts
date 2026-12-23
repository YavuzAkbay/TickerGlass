import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const check = vi.hoisted(() => vi.fn());
vi.mock('./updater', () => ({ checkForDesktopUpdate: check }));

import { useUiStore } from '../store/ui';
import { remindLater, setAutoUpdateCheck, startUpdateReminder } from './updateReminder';

const HOUR = 3_600_000;
const win: { __TICKERGLASS_DESKTOP__?: unknown } = {};
const found = { available: true, version: '9.0.0', notes: 'New things' };
let stop = () => {};

beforeEach(() => {
  vi.useFakeTimers();
  const data = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => void data.set(k, v),
    removeItem: (k: string) => void data.delete(k),
  });
  vi.stubGlobal('window', win);
  win.__TICKERGLASS_DESKTOP__ = { version: '0.6.0', platform: 'macos', mode: 'local' };
  check.mockReset().mockResolvedValue(found);
  useUiStore.setState({ dialog: null, dialogArg: undefined });
});
afterEach(() => {
  stop();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const dialog = () => useUiStore.getState().dialog;

describe('startUpdateReminder', () => {
  it('opens the update window shortly after start', async () => {
    stop = startUpdateReminder();
    expect(check).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(dialog()).toBe('desktopUpdate');
    expect(useUiStore.getState().dialogArg).toEqual(found);
  });

  it('stays quiet when up to date or offline, and checks again later', async () => {
    check.mockResolvedValueOnce({ available: false });
    check.mockRejectedValueOnce(new Error('offline'));
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    stop = startUpdateReminder();
    await vi.advanceTimersByTimeAsync(10_000);
    await vi.advanceTimersByTimeAsync(12 * HOUR);
    expect(check).toHaveBeenCalledTimes(2);
    expect(dialog()).toBeNull();
    await vi.advanceTimersByTimeAsync(12 * HOUR);
    expect(dialog()).toBe('desktopUpdate');
  });

  it('waits for an open dialog to close', async () => {
    useUiStore.setState({ dialog: 'settings' });
    stop = startUpdateReminder();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(dialog()).toBe('settings');
    useUiStore.setState({ dialog: null });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(dialog()).toBe('desktopUpdate');
  });

  it('"Later" keeps quiet about that version for a day, not about a newer one', async () => {
    remindLater('9.0.0');
    stop = startUpdateReminder();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(dialog()).toBeNull();
    check.mockResolvedValue({ ...found, version: '9.1.0' });
    await vi.advanceTimersByTimeAsync(12 * HOUR);
    expect(dialog()).toBe('desktopUpdate');
  });

  it('does nothing when turned off, in a browser, or on a remote server', async () => {
    setAutoUpdateCheck(false);
    stop = startUpdateReminder();
    await vi.advanceTimersByTimeAsync(13 * HOUR);
    stop();
    setAutoUpdateCheck(true);
    win.__TICKERGLASS_DESKTOP__ = { version: '0.6.0', platform: 'macos', mode: 'remote' };
    stop = startUpdateReminder();
    delete win.__TICKERGLASS_DESKTOP__;
    const stop2 = startUpdateReminder();
    await vi.advanceTimersByTimeAsync(13 * HOUR);
    stop2();
    expect(check).not.toHaveBeenCalled();
  });
});
