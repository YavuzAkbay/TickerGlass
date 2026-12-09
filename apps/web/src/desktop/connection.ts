import { desktopInfo } from './index';

/** What Settings → Desktop shows about where the app gets its data. */
export interface Connection {
  mode: 'local' | 'remote';
  /** The server's `host[:port]` in remote mode (the page itself is served from there). */
  host: string;
}

/** Null outside the desktop app. */
export function connectionInfo(): Connection | null {
  const info = desktopInfo();
  if (!info) return null;
  if (info.mode === 'remote') {
    return { mode: 'remote', host: typeof location === 'undefined' ? '' : location.host };
  }
  return { mode: 'local', host: '' };
}

/** Shows the shell's "how do you want to use TickerGlass" window (the user decides there). */
export async function openModeChooser(): Promise<void> {
  const { invoke } = await import('@tauri-apps/api/core');
  await invoke('open_mode_chooser');
}
