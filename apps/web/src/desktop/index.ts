/**
 * Desktop adapter: the Tauri shell defines `window.__TICKERGLASS_DESKTOP__` before the page runs
 * (no IPC needed to find out). Everything Tauri-specific in the web app goes through
 * `src/desktop/*` and imports `@tauri-apps/*` dynamically, only when `isDesktop()`.
 */

export interface DesktopInfo {
  version: string;
  platform: string;
  /** `local`: the bundled server on this computer. `remote`: the user's own self-hosted server. */
  mode: 'local' | 'remote';
}

declare global {
  interface Window {
    __TICKERGLASS_DESKTOP__?: DesktopInfo;
  }
}

/** The shell's marker, or null in a normal browser. */
export function desktopInfo(): DesktopInfo | null {
  if (typeof window === 'undefined') return null;
  const info = window.__TICKERGLASS_DESKTOP__;
  return info && typeof info === 'object' ? info : null;
}

export const isDesktop = (): boolean => desktopInfo() !== null;

/** The desktop app showing the user's own server (the page origin is that server). */
export const isRemoteDesktop = (): boolean => desktopInfo()?.mode === 'remote';

/** The desktop app running its bundled server (the page origin is `127.0.0.1`). */
export const isLocalDesktop = (): boolean => {
  const info = desktopInfo();
  return info !== null && info.mode !== 'remote';
};
