import { isDesktop } from './index';

export type SaveResult = 'saved' | 'cancelled';

/** Mirror the Rust caps in `files.rs`: backups (`.db`, `.gz`, `.enc`) may be large, the rest not. */
export const MAX_SAVE_BYTES = 64 * 1024 * 1024;
export const MAX_BACKUP_BYTES = 512 * 1024 * 1024;
const BACKUP_EXTENSIONS = new Set(['db', 'gz', 'enc']);

export const saveLimit = (filename: string): number =>
  BACKUP_EXTENSIONS.has(filename.split('.').pop()?.toLowerCase() ?? '')
    ? MAX_BACKUP_BYTES
    : MAX_SAVE_BYTES;

/** The browser path: a Blob and an `<a download>`; the browser decides where it lands. */
function browserDownload(blob: Blob, filename: string): void {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

/**
 * Save `blob` as `filename`. Browser: a normal download (always `'saved'`). Desktop: a native
 * save dialog through the `save_file` command, raw bytes as the request body; `'cancelled'`
 * when the user closes the dialog. Rejects on a real failure.
 */
export async function saveFile(blob: Blob, filename: string): Promise<SaveResult> {
  if (!isDesktop()) {
    browserDownload(blob, filename);
    return 'saved';
  }
  const limit = saveLimit(filename);
  if (blob.size > limit) throw new Error(`The file is larger than ${limit >> 20} MB`);
  const { invoke } = await import('@tauri-apps/api/core');
  const bytes = new Uint8Array(await blob.arrayBuffer());
  return await invoke<SaveResult>('save_file', bytes, {
    headers: { 'x-tg-filename': encodeURIComponent(filename) },
  });
}
