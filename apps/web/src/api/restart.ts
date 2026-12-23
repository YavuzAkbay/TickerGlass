/** Restart the server from the app and notice when the new one answers. */
import { UPLOAD_HEADER } from './backups';
import { requestJson } from './client';

/** Header of `GET /health/ready`: changes with every start of the server. */
export const BOOT_HEADER = 'X-TickerGlass-Boot';
const POLL_MS = 500;
/** A large database can take a while to be put in place. */
const WAIT_MS = 180_000;
/** One check; a server going down can leave a request hanging. */
const CHECK_MS = 5000;

/** Ask for the restart; resolves to the id of the start that is about to end. */
export async function restartServer(): Promise<string> {
  const { boot } = await requestJson<{ boot: string }>('POST', '/server/restart', undefined, {
    headers: { [UPLOAD_HEADER]: '1' },
  });
  return boot;
}

/** Resolves to true once a server started after `boot` is ready, false when none came in time. */
export async function waitForRestart(boot: string, waitMs = WAIT_MS): Promise<boolean> {
  const end = Date.now() + waitMs;
  while (Date.now() < end) {
    await new Promise((done) => setTimeout(done, POLL_MS));
    try {
      const res = await fetch('/api/health/ready', {
        cache: 'no-store',
        signal: AbortSignal.timeout(CHECK_MS),
      });
      const now = res.headers.get(BOOT_HEADER);
      if (res.ok && now && now !== boot) return true;
    } catch {
      // Down for the moment: keep asking.
    }
  }
  return false;
}
