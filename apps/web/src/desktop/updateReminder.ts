import { useUiStore } from '../store/ui';
import { isLocalDesktop } from './index';
import { checkForDesktopUpdate, type UpdateStatus } from './updater';

/**
 * The desktop app looks for a new version by itself (shortly after start, then twice a day) and
 * opens a window when there is one. Settings → Desktop turns it off. Browsers and the app showing
 * a remote server never check: they cannot install anything.
 */
export type AvailableUpdate = Extract<UpdateStatus, { available: true }>;

const PREF_KEY = 'tickerglass-update-check';
const LATER_KEY = 'tickerglass-update-later';

const FIRST_CHECK_MS = 10_000;
const CHECK_EVERY_MS = 12 * 3_600_000;
/** How soon to try again when another dialog is in the way. */
const RETRY_MS = 60_000;
/** "Later" keeps quiet about that version for this long. */
const LATER_MS = 24 * 3_600_000;

function read(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function write(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    // Storage blocked: nothing to remember.
  }
}

/** On unless the user turned it off. */
export const autoUpdateCheck = (): boolean => read(PREF_KEY) !== 'off';
export const setAutoUpdateCheck = (on: boolean): void => write(PREF_KEY, on ? 'on' : 'off');

/** "Later": do not offer `version` again for a day. */
export function remindLater(version: string, now = Date.now()): void {
  write(LATER_KEY, JSON.stringify({ version, until: now + LATER_MS }));
}

/** Whether "Later" still holds for `version` (a newer version is offered at once). */
export function isPutOff(version: string, now = Date.now()): boolean {
  try {
    const v = JSON.parse(read(LATER_KEY) ?? 'null') as {
      version?: unknown;
      until?: unknown;
    } | null;
    return v?.version === version && typeof v.until === 'number' && now < v.until;
  } catch {
    return false;
  }
}

/** Starts the checks; returns the stop function (a no-op outside the local desktop app). */
export function startUpdateReminder(): () => void {
  if (!isLocalDesktop()) return () => {};
  let stopped = false;
  let timer: ReturnType<typeof setTimeout>;
  const next = (ms: number) => {
    if (!stopped) timer = setTimeout(() => void tick(), ms);
  };
  const tick = async () => {
    if (!autoUpdateCheck()) return next(CHECK_EVERY_MS);
    // Never over something the user is doing.
    if (useUiStore.getState().dialog) return next(RETRY_MS);
    let found: UpdateStatus;
    try {
      found = await checkForDesktopUpdate();
    } catch (err) {
      // Offline or GitHub unreachable: not worth a message nobody asked for.
      console.warn('update check failed', err);
      return next(CHECK_EVERY_MS);
    }
    if (stopped || found === 'unsupported') return;
    if (found.available && !isPutOff(found.version)) {
      if (useUiStore.getState().dialog) return next(RETRY_MS);
      useUiStore.getState().openDialog('desktopUpdate', found);
    }
    next(CHECK_EVERY_MS);
  };
  next(FIRST_CHECK_MS);
  return () => {
    stopped = true;
    clearTimeout(timer);
  };
}
