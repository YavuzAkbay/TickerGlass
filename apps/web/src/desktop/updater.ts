/**
 * App updates in the desktop shell. The signed Tauri updater is wired in a later phase; until
 * then the desktop app reports `'unsupported'` and the web "new version" UI (GitHub release,
 * Docker images) is not shown.
 */
export type UpdateStatus = { available: boolean; version?: string } | 'unsupported';

export async function checkForDesktopUpdate(): Promise<UpdateStatus> {
  return 'unsupported';
}
