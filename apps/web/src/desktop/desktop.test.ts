import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const invoke = vi.fn();
class FakeChannel<T> {
  onmessage: (m: T) => void = () => {};
}
const channels: FakeChannel<unknown>[] = [];
vi.mock('@tauri-apps/api/core', () => ({
  invoke: (...a: unknown[]) => invoke(...a),
  Channel: class extends FakeChannel<unknown> {
    constructor() {
      super();
      channels.push(this);
    }
  },
}));

const plugin = vi.hoisted(() => ({
  isPermissionGranted: vi.fn(),
  requestPermission: vi.fn(),
  sendNotification: vi.fn(),
}));
vi.mock('@tauri-apps/plugin-notification', () => ({
  isPermissionGranted: () => plugin.isPermissionGranted(),
  requestPermission: () => plugin.requestPermission(),
  sendNotification: (o: unknown) => plugin.sendNotification(o),
}));

const INFO = { version: '0.4.2', platform: 'macos', mode: 'local' } as const;
const REMOTE_INFO = { ...INFO, mode: 'remote' } as const;
// Node test environment: a minimal window / document.
const listeners = new Map<string, () => void>();
const win: { __TICKERGLASS_DESKTOP__?: unknown; addEventListener: unknown } = {
  addEventListener: (type: string, fn: () => void) => listeners.set(type, fn),
};
const setDesktop = (on: boolean, mode: 'local' | 'remote' = 'local') => {
  if (on) win.__TICKERGLASS_DESKTOP__ = mode === 'remote' ? REMOTE_INFO : INFO;
  else delete win.__TICKERGLASS_DESKTOP__;
};

beforeEach(() => {
  invoke.mockReset();
  listeners.clear();
  vi.stubGlobal('window', win);
  vi.stubGlobal('location', { origin: 'http://localhost:5173' });
});
afterEach(() => {
  setDesktop(false);
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('isDesktop / desktopInfo', () => {
  it('is false in a browser and true with the shell marker', async () => {
    const { isDesktop, desktopInfo } = await import('./index');
    expect(isDesktop()).toBe(false);
    expect(desktopInfo()).toBeNull();
    setDesktop(true);
    expect(isDesktop()).toBe(true);
    expect(desktopInfo()).toEqual(INFO);
  });
});

describe('saveFile', () => {
  it('downloads through an <a download> in a browser', async () => {
    const { saveFile } = await import('./save');
    const click = vi.fn();
    const a = { href: '', download: '', click, remove: vi.fn() };
    vi.stubGlobal('document', { createElement: () => a, body: { appendChild: vi.fn() } });
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:x');
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
    const r = await saveFile(new Blob(['hi']), 'a.txt');
    expect(r).toBe('saved');
    expect(click).toHaveBeenCalledOnce();
    expect(a.download).toBe('a.txt');
    expect(invoke).not.toHaveBeenCalled();
  });

  it('sends raw bytes and the encoded name to save_file on desktop', async () => {
    setDesktop(true);
    invoke.mockResolvedValue('cancelled');
    const { saveFile } = await import('./save');
    const r = await saveFile(new Blob([new Uint8Array([1, 2, 3])]), 'Çay list.json');
    expect(r).toBe('cancelled');
    const [cmd, body, opts] = invoke.mock.calls[0] as [string, Uint8Array, { headers: object }];
    expect(cmd).toBe('save_file');
    expect([...body]).toEqual([1, 2, 3]);
    expect(opts.headers).toEqual({ 'x-tg-filename': encodeURIComponent('Çay list.json') });
  });

  it('enforces the per-extension size cap before sending', async () => {
    setDesktop(true);
    const { saveFile, saveLimit, MAX_SAVE_BYTES, MAX_BACKUP_BYTES } = await import('./save');
    expect(saveLimit('a.CSV')).toBe(MAX_SAVE_BYTES);
    expect(saveLimit('a.db.gz.enc')).toBe(MAX_BACKUP_BYTES);
    const big = { size: MAX_SAVE_BYTES + 1 } as Blob;
    await expect(saveFile(big, 'a.csv')).rejects.toThrow(/64 MB/);
    expect(invoke).not.toHaveBeenCalled();
  });

  it('rejects when the command fails', async () => {
    setDesktop(true);
    invoke.mockRejectedValue('cannot write the file');
    const { saveFile } = await import('./save');
    await expect(saveFile(new Blob(['x']), 'a.txt')).rejects.toBe('cannot write the file');
  });
});

describe('shareOrigin', () => {
  it('is location.origin in a browser', async () => {
    const { shareOrigin } = await import('./share');
    expect(shareOrigin()).toBe('http://localhost:5173');
  });

  it('is the (null) desktop constant on desktop', async () => {
    setDesktop(true);
    const { shareOrigin, DESKTOP_SHARE_ORIGIN } = await import('./share');
    expect(shareOrigin()).toBe(DESKTOP_SHARE_ORIGIN);
    expect(shareOrigin()).toBeNull();
    const { canShareLink, shareBaseUrl } = await import('../share/codec');
    expect(canShareLink()).toBe(false);
    expect(shareBaseUrl()).toBe('');
  });
});

describe('shareOrigin in remote mode', () => {
  it('is the server address, so share links work', async () => {
    setDesktop(true, 'remote');
    vi.stubGlobal('location', { origin: 'https://tg.example.com' });
    const { shareOrigin } = await import('./share');
    expect(shareOrigin()).toBe('https://tg.example.com');
    const { canShareLink } = await import('../share/codec');
    expect(canShareLink()).toBe(true);
  });

  it('the local/remote helpers follow the marker', async () => {
    const { isLocalDesktop, isRemoteDesktop } = await import('./index');
    expect([isLocalDesktop(), isRemoteDesktop()]).toEqual([false, false]);
    setDesktop(true);
    expect([isLocalDesktop(), isRemoteDesktop()]).toEqual([true, false]);
    setDesktop(true, 'remote');
    expect([isLocalDesktop(), isRemoteDesktop()]).toEqual([false, true]);
  });
});

describe('the connection line', () => {
  it('is absent in a browser and names the mode in the app', async () => {
    const { connectionInfo } = await import('./connection');
    expect(connectionInfo()).toBeNull();
    setDesktop(true);
    expect(connectionInfo()).toEqual({ mode: 'local', host: '' });
    setDesktop(true, 'remote');
    vi.stubGlobal('location', {
      origin: 'https://tg.example.com:8443',
      host: 'tg.example.com:8443',
    });
    expect(connectionInfo()).toEqual({ mode: 'remote', host: 'tg.example.com:8443' });
  });

  it('asks the shell to open the chooser', async () => {
    invoke.mockResolvedValue(undefined);
    const { openModeChooser } = await import('./connection');
    await openModeChooser();
    expect(invoke).toHaveBeenCalledWith('open_mode_chooser');
  });
});

describe('setupServiceWorker', () => {
  const stub = () => {
    const register = vi.fn(async () => ({}));
    const unregister = vi.fn(async () => true);
    const getRegistrations = vi.fn(async () => [{ unregister }, { unregister }]);
    vi.stubGlobal('navigator', { serviceWorker: { register, getRegistrations } });
    return { register, unregister, getRegistrations };
  };

  it('registers on load in a production browser', async () => {
    const { register } = stub();
    const { setupServiceWorker } = await import('./serviceWorker');
    setupServiceWorker(true);
    listeners.get('load')?.();
    expect(register).toHaveBeenCalledWith('/sw.js');
  });

  it('does nothing in a dev browser', async () => {
    const { register, getRegistrations } = stub();
    const { setupServiceWorker } = await import('./serviceWorker');
    setupServiceWorker(false);
    listeners.get('load')?.();
    expect(register).not.toHaveBeenCalled();
    expect(getRegistrations).not.toHaveBeenCalled();
  });

  it('keeps going when removing a registration fails', async () => {
    setDesktop(true);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const register = vi.fn();
    vi.stubGlobal('navigator', {
      serviceWorker: { register, getRegistrations: vi.fn().mockRejectedValue(new Error('x')) },
    });
    const { setupServiceWorker } = await import('./serviceWorker');
    setupServiceWorker(true);
    await vi.waitFor(() => expect(warn).toHaveBeenCalled());
    expect(register).not.toHaveBeenCalled();
  });

  it('never registers on desktop and removes old registrations', async () => {
    setDesktop(true);
    const { register, unregister } = stub();
    const { setupServiceWorker } = await import('./serviceWorker');
    setupServiceWorker(true);
    listeners.get('load')?.();
    await vi.waitFor(() => expect(unregister).toHaveBeenCalledTimes(2));
    expect(register).not.toHaveBeenCalled();
  });
});

describe('desktop notifications', () => {
  const store = new Map<string, string>();
  beforeEach(() => {
    store.clear();
    for (const f of Object.values(plugin)) f.mockReset();
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
      removeItem: (k: string) => void store.delete(k),
    });
  });

  it('has no module-level side effect: nothing is asked on import', async () => {
    setDesktop(true);
    await import('./notify');
    expect(plugin.isPermissionGranted).not.toHaveBeenCalled();
  });

  it('refresh reads the OS permission, granted or not', async () => {
    const { refreshPermission, desktopPermission } = await import('./notify');
    plugin.isPermissionGranted.mockResolvedValue(true);
    expect(await refreshPermission()).toBe('granted');
    expect(desktopPermission()).toBe('granted');
    plugin.isPermissionGranted.mockResolvedValue(false);
    expect(await refreshPermission()).toBe('default');
  });

  it('remembers a denial so it survives a restart, and clears it once granted', async () => {
    const { requestDesktopPermission, refreshPermission, DENIED_KEY } = await import('./notify');
    plugin.requestPermission.mockResolvedValue('denied');
    expect(await requestDesktopPermission()).toBe('denied');
    expect(store.get(DENIED_KEY)).toBe('1');
    plugin.isPermissionGranted.mockResolvedValue(false);
    expect(await refreshPermission()).toBe('denied');
    plugin.isPermissionGranted.mockResolvedValue(true);
    expect(await refreshPermission()).toBe('granted');
    expect(store.has(DENIED_KEY)).toBe(false);
  });

  it('a dismissed prompt stays default and stores nothing', async () => {
    const { requestDesktopPermission, DENIED_KEY } = await import('./notify');
    plugin.requestPermission.mockResolvedValue('default');
    expect(await requestDesktopPermission()).toBe('default');
    expect(store.has(DENIED_KEY)).toBe(false);
  });

  it('is unsupported when the plugin throws', async () => {
    const { requestDesktopPermission } = await import('./notify');
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    plugin.requestPermission.mockRejectedValue(new Error('no ipc'));
    expect(await requestDesktopPermission()).toBe('unsupported');
  });

  it('the web app sends no native notification in the desktop shell (Rust is the sender)', async () => {
    setDesktop(true);
    const ctor = vi.fn();
    vi.stubGlobal('Notification', ctor);
    const { showBrowserNotification } = await import('../alerts/notify');
    showBrowserNotification('AAPL', { body: 'above 200', tag: 'alert-1' }, () => {});
    expect(ctor).not.toHaveBeenCalled();
    expect(plugin.sendNotification).not.toHaveBeenCalled();
  });

  it('remote desktop: the page sends the native notification itself', async () => {
    setDesktop(true, 'remote');
    invoke.mockResolvedValue({
      keepRunningInBackground: true,
      startAtLogin: false,
      pauseNotifications: false,
    });
    const ctor = vi.fn();
    vi.stubGlobal('Notification', ctor);
    const { showBrowserNotification } = await import('../alerts/notify');
    showBrowserNotification('AAPL', { body: 'above 200', tag: 'alert-1' }, () => {});
    await vi.waitFor(() =>
      expect(plugin.sendNotification).toHaveBeenCalledWith({ title: 'AAPL', body: 'above 200' }),
    );
    expect(ctor).not.toHaveBeenCalled();
  });

  it('remote desktop: paused notifications stay silent', async () => {
    setDesktop(true, 'remote');
    invoke.mockResolvedValue({
      keepRunningInBackground: true,
      startAtLogin: false,
      pauseNotifications: true,
    });
    const { showBrowserNotification } = await import('../alerts/notify');
    showBrowserNotification('AAPL', { body: 'above 200', tag: 'alert-1' }, () => {});
    await vi.waitFor(() => expect(invoke).toHaveBeenCalledWith('get_desktop_prefs'));
    await Promise.resolve();
    expect(plugin.sendNotification).not.toHaveBeenCalled();
  });

  it('remote desktop: still notifies when the pause state cannot be read', async () => {
    setDesktop(true, 'remote');
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    invoke.mockRejectedValue(new Error('no ipc'));
    const { showBrowserNotification } = await import('../alerts/notify');
    showBrowserNotification('AAPL', { body: 'x', tag: 'alert-1' }, () => {});
    await vi.waitFor(() => expect(plugin.sendNotification).toHaveBeenCalled());
  });

  it('a browser still gets the Notification API', async () => {
    const click = vi.fn();
    const made: { onclick?: () => void; close: () => void }[] = [];
    vi.stubGlobal(
      'Notification',
      class {
        onclick?: () => void;
        close = vi.fn();
        constructor(
          public title: string,
          public options: unknown,
        ) {
          made.push(this);
        }
      },
    );
    const { showBrowserNotification } = await import('../alerts/notify');
    showBrowserNotification('AAPL', { body: 'above 200', tag: 'alert-1' }, click);
    expect(made).toHaveLength(1);
  });

  it('alerts route to the native notification on desktop, not Notification', async () => {
    setDesktop(true);
    plugin.requestPermission.mockResolvedValue('granted');
    const { requestBrowserPermission, browserPermission } = await import('../alerts/notify');
    expect(await requestBrowserPermission()).toBe('granted');
    expect(browserPermission()).toBe('granted');
  });
});

describe('desktop updater', () => {
  it('is unsupported in a browser and when connected to a remote server', async () => {
    const { checkForDesktopUpdate } = await import('./updater');
    expect(await checkForDesktopUpdate()).toBe('unsupported');
    setDesktop(true, 'remote');
    expect(await checkForDesktopUpdate()).toBe('unsupported');
    expect(invoke).not.toHaveBeenCalled();
  });

  it('maps the shell answers', async () => {
    setDesktop(true);
    const { checkForDesktopUpdate } = await import('./updater');
    invoke.mockResolvedValueOnce({ status: 'unsupported' });
    expect(await checkForDesktopUpdate()).toBe('unsupported');
    invoke.mockResolvedValueOnce({ status: 'upToDate', version: '0.4.2' });
    expect(await checkForDesktopUpdate()).toEqual({ available: false, version: '0.4.2' });
    invoke.mockResolvedValueOnce({
      status: 'available',
      version: '0.5.0',
      notes: 'Fixes',
      date: null,
    });
    expect(await checkForDesktopUpdate()).toEqual({
      available: true,
      version: '0.5.0',
      notes: 'Fixes',
      date: undefined,
    });
    expect(invoke).toHaveBeenCalledWith('check_update');
    invoke.mockResolvedValueOnce({ status: 'nonsense' });
    await expect(checkForDesktopUpdate()).rejects.toThrow('Unexpected');
  });

  it('installs with progress over a channel and never in remote mode', async () => {
    const { installDesktopUpdate, parseInstallEvent } = await import('./updater');
    setDesktop(true, 'remote');
    await expect(installDesktopUpdate(() => {})).rejects.toThrow();
    expect(invoke).not.toHaveBeenCalled();

    setDesktop(true);
    const seen: unknown[] = [];
    invoke.mockImplementationOnce(async (_cmd: string, args: { onEvent: FakeChannel<unknown> }) => {
      args.onEvent.onmessage({ event: 'started', total: 200 });
      args.onEvent.onmessage({ event: 'progress', downloaded: 50 });
      args.onEvent.onmessage({ event: 'bogus' });
      args.onEvent.onmessage({ event: 'installing' });
      args.onEvent.onmessage({ event: 'restarting' });
    });
    await installDesktopUpdate((p) => seen.push(p));
    expect(invoke.mock.calls[0]?.[0]).toBe('install_update');
    expect(seen).toEqual([
      { phase: 'downloading', downloaded: 0, total: 200 },
      { phase: 'downloading', downloaded: 50, total: 200 },
      { phase: 'installing' },
      { phase: 'restarting' },
    ]);
    expect(parseInstallEvent(null)).toBeNull();
  });
});
