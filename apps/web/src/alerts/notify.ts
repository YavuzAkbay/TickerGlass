/** In-app alert notifications: toast, sound and browser Notification (docs/alerts.md §5.6). */
import type { AlertLogEntry, AlertNotify } from '@tickerglass/alerts';
import { isDesktop, isLocalDesktop } from '../desktop';
import {
  desktopPermission,
  requestDesktopPermission,
  sendDesktopNotification,
} from '../desktop/notify';
import { getDesktopPrefs } from '../desktop/prefs';
import { actionToast } from '../ui/Toast';
import { onAlertFired, type FiredAlertInfo } from './events';
import { openAlertLog, pulseAlert, useAlerts } from './store';
import { readAlertPrefs, type AlertPrefs } from './prefs';
import { playSound } from './sound';

export type Visibility = 'visible' | 'hidden';
export type NotifPermission = 'default' | 'granted' | 'denied' | 'unsupported';

/** Used when the alert is unknown (deleted, or not loaded yet). */
export const DEFAULT_NOTIFY: Pick<AlertNotify, 'toast' | 'sound' | 'browser'> = {
  toast: true,
  sound: true,
  browser: false,
};

/** Sound rings only in visible tabs, so several open tabs normally ring once. */
export function shouldPlaySound(notify: Pick<AlertNotify, 'sound'>, vis: Visibility): boolean {
  return notify.sound && vis === 'visible';
}

/** A browser notification only when this tab is hidden and permission was granted. */
export function shouldBrowserNotify(
  notify: Pick<AlertNotify, 'browser'>,
  vis: Visibility,
  permission: NotifPermission,
): boolean {
  return notify.browser && vis === 'hidden' && permission === 'granted';
}

/** Same tag in every tab: the browser merges the duplicates. */
export const notificationTag = (entry: Pick<AlertLogEntry, 'id'>): string => `alert-${entry.id}`;

export interface NotifyDeps {
  visibility: () => Visibility;
  permission: () => NotifPermission;
  prefs: () => AlertPrefs;
  notifyFor: (entry: AlertLogEntry) => Pick<AlertNotify, 'toast' | 'sound' | 'browser'>;
  toast: (message: string, ms: number, openLog: () => void) => void;
  sound: (prefs: AlertPrefs) => void;
  browser: (title: string, options: { body: string; tag: string }, onClick: () => void) => void;
  openLog: (id: number) => void;
}

/** Handle one fire; returns which channels ran. */
export function notifyFire(deps: NotifyDeps, entry: AlertLogEntry) {
  const notify = deps.notifyFor(entry);
  const prefs = deps.prefs();
  const vis = deps.visibility();
  const ran = { toast: false, sound: false, browser: false };
  if (notify.toast) {
    deps.toast(entry.message, prefs.toastMs, () => deps.openLog(entry.id));
    ran.toast = true;
  }
  if (shouldPlaySound(notify, vis)) {
    deps.sound(prefs);
    ran.sound = true;
  }
  if (shouldBrowserNotify(notify, vis, deps.permission())) {
    deps.browser(entry.alertName, { body: entry.message, tag: notificationTag(entry) }, () =>
      deps.openLog(entry.id),
    );
    ran.browser = true;
  }
  return ran;
}

export const browserPermission = (): NotifPermission =>
  isDesktop()
    ? desktopPermission()
    : typeof Notification === 'undefined'
      ? 'unsupported'
      : Notification.permission;

/** Ask for notification permission (from a user gesture). */
export async function requestBrowserPermission(): Promise<NotifPermission> {
  if (isDesktop()) return requestDesktopPermission();
  if (typeof Notification === 'undefined') return 'unsupported';
  try {
    return await Notification.requestPermission();
  } catch {
    return Notification.permission;
  }
}

/**
 * Remote desktop: the page sends the native notification itself through the shell, unless the
 * user paused alert notifications (the menu-bar switch). The shell's own listener cannot sign in
 * to a remote server, so there is no second sender. Best effort: a hidden webview is throttled.
 */
async function showRemoteDesktopNotification(title: string, body: string): Promise<void> {
  try {
    if ((await getDesktopPrefs()).pauseNotifications) return;
  } catch (err) {
    // Cannot tell: notify (an alert the user asked to be told about beats silence).
    console.warn('desktop preferences unavailable', err);
  }
  await sendDesktopNotification(title, body);
}

/**
 * The browser's Notification for a hidden tab. Not in the local desktop shell: a hidden webview
 * is throttled, so the shell's own `/ws` listener (`alerts_ws.rs`) sends the native notification
 * and is the only sender. The toast and sound here still run. In remote desktop mode the page
 * sends it through the shell (see above).
 */
export function showBrowserNotification(
  title: string,
  options: { body: string; tag: string },
  onClick: () => void,
): void {
  if (isLocalDesktop()) return;
  if (isDesktop()) {
    void showRemoteDesktopNotification(title, options.body);
    return;
  }
  try {
    const n = new Notification(title, options);
    n.onclick = () => {
      window.focus();
      onClick();
      n.close();
    };
  } catch (err) {
    console.warn('browser notification failed', err);
  }
}

const liveDeps = (): NotifyDeps => ({
  visibility: () => (document.visibilityState === 'hidden' ? 'hidden' : 'visible'),
  permission: browserPermission,
  prefs: readAlertPrefs,
  notifyFor: (entry) =>
    (entry.alertId ? useAlerts.getState().alerts[entry.alertId]?.notify : undefined) ??
    DEFAULT_NOTIFY,
  toast: (message, ms, openLog) =>
    void actionToast(message, [{ label: 'Open log', run: openLog }], 'info', ms),
  sound: (p) => void playSound(p.sound, p.volume),
  browser: showBrowserNotification,
  openLog: (id) => openAlertLog(id),
});

/** Notify on every fire (from `persist/bootstrap.ts`); returns the stop function. */
export function startAlertNotifications(deps: NotifyDeps = liveDeps()): () => void {
  return onAlertFired((entry: AlertLogEntry, _alert: FiredAlertInfo | null) => {
    notifyFire(deps, entry);
    if (entry.alertId) pulseAlert(entry.alertId);
  });
}
