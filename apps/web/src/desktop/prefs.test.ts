import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const invoke = vi.fn();
const listen = vi.fn();
vi.mock('@tauri-apps/api/core', () => ({ invoke: (...a: unknown[]) => invoke(...a) }));
vi.mock('@tauri-apps/api/event', () => ({ listen: (...a: unknown[]) => listen(...a) }));

const win: { __TICKERGLASS_DESKTOP__?: unknown } = {};
const PREFS = { keepRunningInBackground: true, startAtLogin: false, pauseNotifications: false };

beforeEach(() => {
  invoke.mockReset();
  listen.mockReset();
  vi.stubGlobal('window', win);
});
afterEach(() => {
  delete win.__TICKERGLASS_DESKTOP__;
  vi.unstubAllGlobals();
});

describe('desktop prefs', () => {
  it('reads and writes through the two commands', async () => {
    const { getDesktopPrefs, setDesktopPrefs } = await import('./prefs');
    invoke.mockResolvedValueOnce(PREFS);
    expect(await getDesktopPrefs()).toEqual(PREFS);
    expect(invoke).toHaveBeenCalledWith('get_desktop_prefs');
    const next = { ...PREFS, pauseNotifications: true };
    invoke.mockResolvedValueOnce(next);
    expect(await setDesktopPrefs({ pauseNotifications: true })).toEqual(next);
    expect(invoke).toHaveBeenLastCalledWith('set_desktop_prefs', {
      prefs: { pauseNotifications: true },
    });
  });

  it('rejects an answer that is not the three booleans', async () => {
    const { getDesktopPrefs, parsePrefs } = await import('./prefs');
    expect(parsePrefs({ keepRunningInBackground: true })).toBeNull();
    expect(parsePrefs(null)).toBeNull();
    invoke.mockResolvedValueOnce({ ...PREFS, startAtLogin: 'yes' });
    await expect(getDesktopPrefs()).rejects.toThrow(/Unexpected/);
  });

  it('passes the shell failure through', async () => {
    const { setDesktopPrefs } = await import('./prefs');
    invoke.mockRejectedValueOnce('cannot change the login item');
    await expect(setDesktopPrefs({ startAtLogin: true })).rejects.toBe(
      'cannot change the login item',
    );
  });

  it('follows changes the shell makes itself (tray pause)', async () => {
    const { onDesktopPrefsChanged, PREFS_EVENT } = await import('./prefs');
    const off = vi.fn();
    let handler: (e: { payload: unknown }) => void = () => {};
    listen.mockImplementation(async (_name: string, fn: typeof handler) => {
      handler = fn;
      return off;
    });
    const seen = vi.fn();
    const stop = await onDesktopPrefsChanged(seen);
    expect(listen.mock.calls[0]![0]).toBe(PREFS_EVENT);
    handler({ payload: { ...PREFS, pauseNotifications: true } });
    handler({ payload: 'junk' });
    expect(seen).toHaveBeenCalledTimes(1);
    expect(seen).toHaveBeenCalledWith({ ...PREFS, pauseNotifications: true });
    stop();
    expect(off).toHaveBeenCalled();
  });
});

describe('startDesktopMenuEvents', () => {
  it('does nothing in a browser', async () => {
    const { startDesktopMenuEvents } = await import('./prefs');
    const stop = startDesktopMenuEvents(() => {});
    stop();
    await Promise.resolve();
    expect(listen).not.toHaveBeenCalled();
  });

  it('opens Settings when the menu says so, and stops listening', async () => {
    win.__TICKERGLASS_DESKTOP__ = { version: '0.4.2', platform: 'macos', mode: 'local' };
    const off = vi.fn();
    let handler: () => void = () => {};
    listen.mockImplementation(async (_name: string, fn: () => void) => {
      handler = fn;
      return off;
    });
    const { startDesktopMenuEvents, OPEN_SETTINGS_EVENT } = await import('./prefs');
    const open = vi.fn();
    const stop = startDesktopMenuEvents(open);
    await vi.waitFor(() => expect(listen).toHaveBeenCalled());
    expect(listen.mock.calls[0]![0]).toBe(OPEN_SETTINGS_EVENT);
    handler();
    expect(open).toHaveBeenCalledOnce();
    stop();
    expect(off).toHaveBeenCalled();
  });
});
