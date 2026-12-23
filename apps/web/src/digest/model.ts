import type { DigestChannel, DigestEdition, DigestPrefs, DigestSchedule } from '../api/digest';
import { isConnected } from '../channels/model';
import type { AlertChannels } from '../api/alerts';
import type { MessageKey } from '../i18n';

export function withChannel(list: DigestChannel[], c: DigestChannel, on: boolean): DigestChannel[] {
  const rest = list.filter((x) => x !== c);
  return on ? [...rest, c] : rest;
}

export function withList(list: string[], id: string, on: boolean): string[] {
  const rest = list.filter((x) => x !== id);
  return on ? [...rest, id] : rest;
}

/** `2026-12-16` as `16 Dec 2026` (the day is a calendar date, so no time zone shift). */
export function formatDay(day: string): string {
  const [y, m, d] = day.split('-').map(Number);
  if (!y || !m || !d) return day;
  return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString('en-GB', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    timeZone: 'UTC',
  });
}

/** The pre-open time the server accepts: `HH:MM`, before noon. */
export function validPreopenTime(value: string): boolean {
  const m = /^([01]\d|2[0-3]):[0-5]\d$/.exec(value);
  return !!m && Number(m[1]) < 12;
}

/** The newest save wins: run `save` after the one before it (a failed one does not stop the
 * chain), so two quick changes reach the server in order. */
export function serial() {
  let tail: Promise<unknown> = Promise.resolve();
  return <T>(job: () => Promise<T>): Promise<T> => {
    const next = tail.then(job, job);
    tail = next.catch(() => undefined);
    return next;
  };
}

export const formatPct = (pct: number): string =>
  `${pct < 0 ? '-' : '+'}${Math.abs(pct).toFixed(2)}%`;

/** Agrees with the rounded number shown: a move of 0.00% has no color. */
export function moveClass(pct: number): 'up' | 'down' | 'flat' {
  const shown = Math.abs(pct).toFixed(2);
  return shown === '0.00' ? 'flat' : pct > 0 ? 'up' : 'down';
}

/** Like the server's layouts: no currency sign, since a snapshot does not say the currency. */
export function formatPrice(value: number | null): string {
  if (value === null) return '';
  const size = Math.abs(value);
  if (size < 0.01) return String(Number(value.toPrecision(3)));
  const digits = size >= 10_000 ? 0 : size >= 1 ? 2 : 4;
  return value.toLocaleString('en-US', {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  });
}

type T = (key: MessageKey, params?: Record<string, string | number>) => string;

/** `today 14:30`, `tomorrow 14:30` or `Mon 28 Dec 14:30`, in the browser's time zone. */
export function whenText(t: T, iso: string, now: Date): string {
  const at = new Date(iso);
  const time = at.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  const midnight = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  // Rounded: a day with a clock change is not 24 hours long.
  const days = Math.round((midnight(at) - midnight(now)) / 86_400_000);
  if (days === 0) return t('digest.when.today', { time });
  if (days === 1) return t('digest.when.tomorrow', { time });
  const day = at.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' });
  return `${day} ${time}`;
}

/** When the close digest comes: it follows the nightly price update, so only "after". Null when
 * no update is scheduled. */
export function closeText(t: T, s: DigestSchedule, now: Date): string | null {
  if (s.closeRunning) return t('digest.when.running');
  if (!s.closeAfter) return null;
  return t('digest.when.after', { when: whenText(t, s.closeAfter, now) });
}

/** Whether a digest sent now goes anywhere: a chosen channel that was disconnected does not
 * count. While the channels are loading (null) a chosen one gets the benefit of the doubt. */
export function hasDestination(
  prefs: Pick<DigestPrefs, 'channels' | 'webhookUrl'>,
  channels: AlertChannels | null,
): boolean {
  return !!prefs.webhookUrl || prefs.channels.some((c) => !channels || isConnected(channels, c));
}

/** The edition that is sent next among those switched on. */
export function nextDigest(
  prefs: Pick<DigestPrefs, DigestEdition>,
  s: DigestSchedule,
): DigestEdition | null {
  const close = !prefs.close
    ? null
    : s.closeRunning
      ? 0
      : s.closeAfter
        ? Date.parse(s.closeAfter)
        : null;
  const preopen = prefs.preopen ? Date.parse(s.preopenAt) : null;
  if (close === null) return preopen === null ? null : 'preopen';
  return preopen === null || close <= preopen ? 'close' : 'preopen';
}
