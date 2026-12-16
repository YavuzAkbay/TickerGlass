/** Typed calls for the daily digest endpoints (docs/digest.md). */
import { requestJson, type RequestOptions } from './client';

type Opts = Pick<RequestOptions, 'signal'>;

export type DigestEdition = 'close' | 'preopen';
export const DIGEST_EDITIONS: DigestEdition[] = ['close', 'preopen'];

export const DIGEST_CHANNELS = [
  'webhook',
  'telegram',
  'email',
  'ntfy',
  'gotify',
  'apprise',
  'slack',
  'mattermost',
] as const;
export type DigestChannel = (typeof DIGEST_CHANNELS)[number];

export const DIGEST_SECTIONS = [
  'market',
  'movers',
  'highs',
  'earnings',
  'alerts',
  'holdings',
] as const;
export type DigestSection = (typeof DIGEST_SECTIONS)[number];

export interface DigestPrefs {
  close: boolean;
  preopen: boolean;
  /** Local time (the instance's screener time zone) of the pre-open edition, `HH:MM`. */
  preopenTime: string;
  channels: DigestChannel[];
  webhookUrl: string | null;
  /** Watchlist ids; empty means every list. */
  lists: string[];
  sections: Record<DigestSection, boolean>;
  ai: boolean;
}

export interface DigestDelivery {
  channel: string;
  status: 'pending' | 'sent' | 'failed';
  error: string | null;
}

export interface DigestEntry {
  id: number;
  edition: DigestEdition;
  day: string;
  createdAt: string;
  subject: string;
  body: string;
  sections: Record<string, number>;
  status: 'queued' | 'nochannel';
  deliveries: DigestDelivery[];
}

export interface DigestPreview {
  edition: DigestEdition;
  day: string;
  subject: string;
  body: string;
  sections: Record<string, number>;
  /** The AI summary is on but only added when the digest is sent. */
  aiSkipped: boolean;
}

export const getDigestPrefs = (o?: Opts) =>
  requestJson<DigestPrefs>('GET', '/digest/prefs', undefined, o);
export const putDigestPrefs = (prefs: DigestPrefs, o?: Opts) =>
  requestJson<DigestPrefs>('PUT', '/digest/prefs', prefs, o);
export const getDigestHistory = (limit = 20, o?: Opts) =>
  requestJson<DigestEntry[]>('GET', '/digest/history', undefined, { ...o, query: { limit } });
export const previewDigest = (edition: DigestEdition, o?: Opts) =>
  requestJson<DigestPreview>('POST', '/digest/preview', undefined, { ...o, query: { edition } });
export const sendDigestNow = (edition: DigestEdition, o?: Opts) =>
  requestJson<DigestEntry>('POST', '/digest/send-now', undefined, { ...o, query: { edition } });
