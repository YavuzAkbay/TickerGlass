import type { AlertChannels } from '../api/alerts';
import { DIGEST_CHANNELS, type DigestChannel } from '../api/digest';

const LABELS: Record<DigestChannel, string> = {
  webhook: 'Webhook',
  telegram: 'Telegram',
  email: 'Email',
  ntfy: 'ntfy',
  gotify: 'Gotify',
  apprise: 'Apprise',
  slack: 'Slack',
  mattermost: 'Mattermost',
};

export const channelLabel = (c: DigestChannel): string => LABELS[c];

/** The instance channels the server has configured, in display order. */
export function configuredChannels(channels: AlertChannels | null): DigestChannel[] {
  if (!channels) return [];
  return DIGEST_CHANNELS.filter((c) => channels[c]?.configured);
}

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
