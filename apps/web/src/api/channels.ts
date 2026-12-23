/** Typed calls for the in-app notification channel settings (docs/alerts.md §4.1). Admins only. */
import type { DeliveryChannel } from '@tickerglass/alerts';
import { requestJson, type RequestOptions } from './client';

type Opts = Pick<RequestOptions, 'signal'>;

export interface ChannelField {
  name: string;
  secret: boolean;
  required: boolean;
  set: boolean;
  /** Always null for a secret. */
  value: string | null;
  /** Masked form of a secret address, e.g. `https://hooks.slack.com/…`. */
  hint: string | null;
}

export interface ChannelConfig {
  id: DeliveryChannel;
  configured: boolean;
  /** `env`: set by whoever runs the server, read-only here. */
  source: 'env' | 'app' | null;
  fields: ChannelField[];
}

export interface TelegramChat {
  id: string;
  title: string;
  type: string;
}

const base = '/alerts/channels';
type Out = { channels: ChannelConfig[] };

export const getChannelConfigs = (o?: Opts) =>
  requestJson<Out>('GET', `${base}/config`, undefined, o).then((r) => r.channels);
/** null clears a field, a field left out keeps its stored value. */
export const saveChannelConfig = (
  id: DeliveryChannel,
  values: Record<string, string | null>,
  o?: Opts,
) => requestJson<Out>('PUT', `${base}/${id}/config`, { values }, o).then((r) => r.channels);
export const removeChannelConfig = (id: DeliveryChannel, o?: Opts) =>
  requestJson<Out>('DELETE', `${base}/${id}/config`, undefined, o).then((r) => r.channels);
/** The chats that wrote to the bot lately; `botToken` null uses the saved one. */
export const findTelegramChats = (botToken: string | null, o?: Opts) =>
  requestJson<{ bot: string | null; chats: TelegramChat[] }>(
    'POST',
    `${base}/telegram/chats`,
    { botToken },
    o,
  );
