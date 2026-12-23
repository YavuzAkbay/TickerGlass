import { beforeEach, describe, expect, it, vi } from 'vitest';
import { translate } from '../i18n';
import type { AlertChannels } from '../api/alerts';
import { closeText, hasDestination, nextDigest, whenText } from './model';
import { markDigestsSeen, noteLatest, useDigestChanges, useDigestUnread } from './store';

const t = (key: Parameters<typeof translate>[1], params?: Record<string, string | number>) =>
  translate('en', key, params);
const local = (day: number, h: number, m = 0) => new Date(2026, 11, day, h, m);
const schedule = {
  timeZone: 'America/New_York',
  preopenAt: local(24, 14, 30).toISOString(),
  closeAfter: local(23, 23, 15).toISOString(),
  closeRunning: false,
};

describe('schedule texts', () => {
  const now = local(23, 11);
  it('names today, tomorrow and later days', () => {
    expect(whenText(t, schedule.closeAfter, now)).toMatch(/^today .*15/);
    expect(whenText(t, schedule.preopenAt, now)).toMatch(/^tomorrow .*30/);
    expect(whenText(t, local(28, 14, 30).toISOString(), now)).toMatch(/^Mon,? 28 Dec .*30/);
  });
  it('the close digest comes after the price update, if there is one', () => {
    expect(closeText(t, schedule, now)).toMatch(/^today .* or later$/);
    expect(closeText(t, { ...schedule, closeRunning: true }, now)).toContain('running now');
    expect(closeText(t, { ...schedule, closeAfter: null }, now)).toBeNull();
  });
  it('picks the next edition among those that are on', () => {
    expect(nextDigest({ close: true, preopen: true }, schedule)).toBe('close');
    expect(nextDigest({ close: false, preopen: true }, schedule)).toBe('preopen');
    expect(nextDigest({ close: false, preopen: false }, schedule)).toBeNull();
    expect(nextDigest({ close: true, preopen: true }, { ...schedule, closeAfter: null })).toBe(
      'preopen',
    );
  });
});

describe('hasDestination', () => {
  const channels = (email: boolean) =>
    ({ email: { configured: email }, ntfy: { configured: true } }) as unknown as AlertChannels;
  it('counts only chosen channels that are connected, or the own webhook', () => {
    const email = { channels: ['email' as const], webhookUrl: null };
    expect(hasDestination(email, channels(true))).toBe(true);
    expect(hasDestination(email, channels(false))).toBe(false);
    expect(hasDestination(email, null)).toBe(true); // still loading
    expect(hasDestination({ channels: [], webhookUrl: null }, channels(true))).toBe(false);
    expect(hasDestination({ channels: [], webhookUrl: 'https://x.example' }, null)).toBe(true);
  });
});

describe('new digest mark', () => {
  const entry = (createdAt: string, status: 'queued' | 'empty' = 'queued') => ({
    createdAt,
    status,
  });
  beforeEach(() => {
    const data = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => data.get(k) ?? null,
      setItem: (k: string, v: string) => void data.set(k, v),
    });
    useDigestUnread.setState({ latest: null, unread: false });
  });

  it('a first visit marks nothing; a later digest does until it is seen', () => {
    const [a, b] = [entry('2026-12-16T22:30:00Z'), entry('2026-12-17T22:30:00Z')];
    noteLatest(a);
    expect(useDigestUnread.getState().unread).toBe(false);
    const seq = useDigestChanges.getState().seq;
    noteLatest(b);
    expect(useDigestUnread.getState().unread).toBe(true);
    expect(useDigestChanges.getState().seq).toBe(seq + 1); // an open panel reloads
    markDigestsSeen(b);
    noteLatest(b);
    expect(useDigestUnread.getState().unread).toBe(false);
  });

  it('the very first digest counts, an empty one does not', () => {
    noteLatest(undefined);
    noteLatest(entry('2026-12-16T22:30:00Z', 'empty'));
    expect(useDigestUnread.getState().unread).toBe(false);
    noteLatest(entry('2026-12-17T22:30:00Z'));
    expect(useDigestUnread.getState().unread).toBe(true);
  });
});
