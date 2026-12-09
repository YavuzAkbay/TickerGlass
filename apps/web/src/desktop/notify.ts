type Permission = 'default' | 'granted' | 'denied' | 'unsupported';

/** Remembered when the user denies the OS prompt: the plugin cannot tell denied from not asked. */
export const DENIED_KEY = 'tg.desktop.notifications.denied';

let cached: Permission = 'default';

function storedDenied(): boolean {
  try {
    return localStorage.getItem(DENIED_KEY) === '1';
  } catch {
    return false;
  }
}

function storeDenied(denied: boolean): void {
  try {
    if (denied) localStorage.setItem(DENIED_KEY, '1');
    else localStorage.removeItem(DENIED_KEY);
  } catch {
    // Storage unavailable: the state only lasts for this session.
  }
}

/** Last known permission (sync, for the notification gate); `refreshPermission` updates it. */
export const desktopPermission = (): Permission => cached;

/** Reads the OS permission into the cache. Called once at startup in the desktop app. */
export async function refreshPermission(): Promise<Permission> {
  try {
    const { isPermissionGranted } = await import('@tauri-apps/plugin-notification');
    if (await isPermissionGranted()) {
      storeDenied(false);
      cached = 'granted';
    } else {
      cached = storedDenied() ? 'denied' : 'default';
    }
  } catch (err) {
    console.warn('notification permission check failed', err);
    cached = 'unsupported';
  }
  return cached;
}

/** Ask the OS (from a user gesture). A denial is remembered so the app stops asking. */
export async function requestDesktopPermission(): Promise<Permission> {
  try {
    const { requestPermission } = await import('@tauri-apps/plugin-notification');
    const r = await requestPermission();
    cached = r === 'granted' ? 'granted' : r === 'denied' ? 'denied' : 'default';
    storeDenied(cached === 'denied');
  } catch (err) {
    console.warn('notification permission request failed', err);
    cached = 'unsupported';
  }
  return cached;
}

/** A native notification. Clicks cannot be observed on desktop, so there is no click handler. */
export async function sendDesktopNotification(title: string, body: string): Promise<void> {
  try {
    const { sendNotification } = await import('@tauri-apps/plugin-notification');
    await sendNotification({ title, body });
  } catch (err) {
    console.warn('desktop notification failed', err);
  }
}
