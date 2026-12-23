import type { useT } from '../i18n';
import { isLocalDesktop } from './index';

/**
 * App updates in the desktop shell (signed Tauri updater, driven from Rust: `src-tauri/src/updater.rs`).
 * Only the app running its own bundled server can use it (a remote server's page cannot install
 * software, so there the answer is `'unsupported'`, as it is in a build without an update key and
 * in a browser). Release notes are plain text from the GitHub release.
 */
export type UpdateStatus =
  | { available: false; version?: string | undefined }
  | { available: true; version: string; notes?: string | undefined; date?: string | undefined }
  | 'unsupported';

/** What `install_update` reports while it works. */
export type InstallProgress =
  | { phase: 'downloading'; downloaded: number; total?: number | undefined }
  | { phase: 'installing' }
  | { phase: 'restarting' };

/** Parses the shell's `check_update` answer; null for anything unexpected. */
export function parseUpdateCheck(raw: unknown): UpdateStatus | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const str = (v: unknown) => (typeof v === 'string' && v !== '' ? v : undefined);
  switch (r.status) {
    case 'unsupported':
      return 'unsupported';
    case 'upToDate':
      return { available: false, version: str(r.version) };
    case 'available': {
      const version = str(r.version);
      if (!version) return null;
      return { available: true, version, notes: str(r.notes), date: str(r.date) };
    }
    default:
      return null;
  }
}

/** Parses one event of the install channel; null for anything unexpected. */
export function parseInstallEvent(raw: unknown, downloaded = 0): InstallProgress | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  switch (r.event) {
    case 'started':
      return {
        phase: 'downloading',
        downloaded: 0,
        total: typeof r.total === 'number' ? r.total : undefined,
      };
    case 'progress':
      return {
        phase: 'downloading',
        downloaded: typeof r.downloaded === 'number' ? r.downloaded : downloaded,
      };
    case 'installing':
      return { phase: 'installing' };
    case 'restarting':
      return { phase: 'restarting' };
    default:
      return null;
  }
}

/** One line saying how far an install is. */
export function progressText(t: ReturnType<typeof useT>, p: InstallProgress): string {
  if (p.phase === 'installing') return t('srv.desktopInstalling');
  if (p.phase === 'restarting') return t('srv.desktopRestarting');
  const pct = p.total ? ` ${Math.min(100, Math.floor((p.downloaded / p.total) * 100))}%` : '';
  return `${t('srv.desktopDownloading')}${pct}`;
}

export async function checkForDesktopUpdate(): Promise<UpdateStatus> {
  if (!isLocalDesktop()) return 'unsupported';
  const { invoke } = await import('@tauri-apps/api/core');
  const status = parseUpdateCheck(await invoke('check_update'));
  if (!status) throw new Error('Unexpected answer from the desktop app');
  return status;
}

/**
 * Downloads the update found by the last check, stops the background services, installs and
 * restarts the app. Resolves only if the install failed to take the app down (it normally
 * restarts first); rejects with the shell's message otherwise.
 */
export async function installDesktopUpdate(
  onProgress: (p: InstallProgress) => void,
): Promise<void> {
  if (!isLocalDesktop()) throw new Error('Updates are not available here');
  const { Channel, invoke } = await import('@tauri-apps/api/core');
  const channel = new Channel<unknown>();
  let total: number | undefined;
  channel.onmessage = (raw) => {
    const p = parseInstallEvent(raw);
    if (!p) return;
    if (p.phase === 'downloading') {
      if (p.total !== undefined) total = p.total;
      onProgress({ ...p, total });
    } else onProgress(p);
  };
  await invoke('install_update', { onEvent: channel });
}
