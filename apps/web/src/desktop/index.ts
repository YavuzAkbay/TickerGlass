/**
 * Desktop adapter: the Tauri shell defines `window.__TICKERGLASS_DESKTOP__` before the page runs
 * (no IPC needed to find out). Everything Tauri-specific in the web app goes through
 * `src/desktop/*` and imports `@tauri-apps/*` dynamically, only when `isDesktop()`.
 */

export interface DesktopInfo {
  version: string;
  platform: string;
  mode: 'local';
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
