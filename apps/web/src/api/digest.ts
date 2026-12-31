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
  'macro',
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

/** A row of a digest group; which fields it has depends on the group's `kind`. */
export interface DigestRow {
  /** moves, names */
  symbol?: string;
  name?: string | null;
  /** moves */
  price?: number | null;
  pct?: number;
  /** stats */
  label?: string;
  value?: string;
  /** lines */
  lead?: string | null;
  text?: string;
}

export interface DigestGroup {
  label: string | null;
  kind: 'moves' | 'stats' | 'names' | 'lines';
  rows: DigestRow[];
  /** Entries there were before the cap. */
  total: number;
}

/** The structured digest every channel lays out (services/digest/build.py). */
export interface DigestContent {
  title: string;
  date: string;
  headline: string | null;
  summary: string | null;
  sections: { key: string; title: string; note: string | null; groups: DigestGroup[] }[];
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
  /** Null for a digest stored before it had structured content. */
  content?: DigestContent | null;
  sections: Record<string, number>;
  /** `empty`: a scheduled digest with nothing to report; it was not sent. */
  status: 'queued' | 'nochannel' | 'empty';
  deliveries: DigestDelivery[];
}

export interface DigestPreview {
  edition: DigestEdition;
  day: string;
  subject: string;
  body: string;
  content?: DigestContent | null;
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
/** A "send now" that waits for the AI summary on the server. */
export interface DigestManualSend {
  edition: DigestEdition;
  day: string;
  status: 'writing' | 'sent' | 'failed';
  /** The summary made it into the digest (meaningful once `sent`). */
  summary: boolean;
}

export const getDigestSend = (o?: Opts) =>
  requestJson<DigestManualSend | null>('GET', '/digest/send-now', undefined, o);
/** The stored digest, or (AI summary on) the background send to follow with `getDigestSend`. */
export const sendDigestNow = (edition: DigestEdition, o?: Opts) =>
  requestJson<DigestEntry | DigestManualSend>('POST', '/digest/send-now', undefined, {
    ...o,
    query: { edition },
  });

/** When each edition is sent next, whether or not it is switched on. */
export interface DigestSchedule {
  /** IANA zone of the pre-open time. */
  timeZone: string;
  preopenAt: string;
  /** Start of the next nightly price update; the close digest follows it. Null: none is
   * scheduled on this server, so no close digest is sent either. */
  closeAfter: string | null;
  /** That update is running: the close digest comes when it is done. */
  closeRunning: boolean;
}
export const getDigestSchedule = (o?: Opts) =>
  requestJson<DigestSchedule>('GET', '/digest/schedule', undefined, o);
