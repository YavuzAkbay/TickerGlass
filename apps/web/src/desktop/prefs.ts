import { isDesktop } from './index';

/** Settings → Desktop; mirrors `PrefsView` in `src-tauri/src/prefs.rs`. */
export interface DesktopPrefs {
  keepRunningInBackground: boolean;
  startAtLogin: boolean;
  pauseNotifications: boolean;
}

/** Event the shell emits when a preference changes outside Settings (the tray's pause item). */
export const PREFS_EVENT = 'tg-desktop-prefs';
/** Event the shell emits for the app menu's "Settings…". */
export const OPEN_SETTINGS_EVENT = 'tg-open-settings';

const KEYS = ['keepRunningInBackground', 'startAtLogin', 'pauseNotifications'] as const;

/** The shell's answer when it has the three booleans; null for anything else. */
export function parsePrefs(raw: unknown): DesktopPrefs | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  if (!KEYS.every((k) => typeof r[k] === 'boolean')) return null;
  return {
    keepRunningInBackground: r.keepRunningInBackground as boolean,
    startAtLogin: r.startAtLogin as boolean,
    pauseNotifications: r.pauseNotifications as boolean,
  };
}

export async function getDesktopPrefs(): Promise<DesktopPrefs> {
  const { invoke } = await import('@tauri-apps/api/core');
  const prefs = parsePrefs(await invoke('get_desktop_prefs'));
  if (!prefs) throw new Error('Unexpected answer from the desktop app');
  return prefs;
}

/**
 * Saves only the fields in `patch` (a stale dialog must not revert the others); resolves to what
 * the shell actually applied (the login item can refuse, or the user can decline its question).
 */
export async function setDesktopPrefs(patch: Partial<DesktopPrefs>): Promise<DesktopPrefs> {
  const { invoke } = await import('@tauri-apps/api/core');
  const applied = parsePrefs(await invoke('set_desktop_prefs', { prefs: patch }));
  if (!applied) throw new Error('Unexpected answer from the desktop app');
  return applied;
}

/** Be told when the shell changes a preference itself; returns the unsubscribe function. */
export async function onDesktopPrefsChanged(
  fn: (prefs: DesktopPrefs) => void,
): Promise<() => void> {
  const { listen } = await import('@tauri-apps/api/event');
  return listen<unknown>(PREFS_EVENT, (e) => {
    const prefs = parsePrefs(e.payload);
    if (prefs) fn(prefs);
  });
}

/**
 * Menu bar items that need the page: "Settings…" (⌘,) opens the Settings dialog. Desktop only;
 * returns the stop function (a no-op in a browser).
 */
export function startDesktopMenuEvents(openSettings: () => void): () => void {
  if (!isDesktop()) return () => {};
  let stopped = false;
  let unlisten: (() => void) | null = null;
  void import('@tauri-apps/api/event')
    .then(({ listen }) => listen(OPEN_SETTINGS_EVENT, () => openSettings()))
    .then((off) => {
      if (stopped) off();
      else unlisten = off;
    })
    .catch((err) => console.warn('desktop menu events unavailable', err));
  return () => {
    stopped = true;
    unlisten?.();
  };
}
