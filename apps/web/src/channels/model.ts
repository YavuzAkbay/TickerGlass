import type { DeliveryChannel } from '@tickerglass/alerts';
import type { AlertChannels } from '../api/alerts';
import type { ChannelConfig } from '../api/channels';
import type { MessageKey } from '../i18n';

/** Every channel, the easiest to set up first. */
export const CHANNEL_IDS = [
  'telegram',
  'email',
  'ntfy',
  'slack',
  'mattermost',
  'gotify',
  'apprise',
  'webhook',
] as const satisfies readonly DeliveryChannel[];

export const CHANNEL_NAMES: Record<DeliveryChannel, string> = {
  telegram: 'Telegram',
  email: 'Email',
  ntfy: 'ntfy',
  slack: 'Slack',
  mattermost: 'Mattermost',
  gotify: 'Gotify',
  apprise: 'Apprise',
  webhook: 'Webhook',
};

export const isConnected = (channels: AlertChannels | null, id: DeliveryChannel): boolean =>
  !!channels?.[id]?.configured;

/** What a picker offers: the connected channels, plus chosen ones that are not (any more). */
export function offered(
  channels: AlertChannels | null,
  selected: (id: DeliveryChannel) => boolean,
  always: readonly DeliveryChannel[] = [],
): DeliveryChannel[] {
  return CHANNEL_IDS.filter(
    (id) => isConnected(channels, id) || selected(id) || always.includes(id),
  );
}

export interface FieldDef {
  name: string;
  label: MessageKey;
  placeholder?: string;
  help?: MessageKey;
  secret?: boolean;
  /** Under "More options". */
  more?: boolean;
  options?: readonly (readonly [value: string, label: MessageKey])[];
}

const PRIORITIES = [
  ['', 'chan.priority.default'],
  ['1', 'chan.priority.min'],
  ['2', 'chan.priority.low'],
  ['4', 'chan.priority.high'],
  ['5', 'chan.priority.max'],
] as const;

/** Form fields per channel, by API name. `ntfy_server` and `ntfy_topic` make up `ntfy_url`. */
export const FIELDS: Record<DeliveryChannel, readonly FieldDef[]> = {
  telegram: [
    {
      name: 'telegram_bot_token',
      label: 'chan.telegram.token',
      placeholder: '123456789:AAE…',
      secret: true,
    },
    { name: 'telegram_chat_id', label: 'chan.telegram.chat', placeholder: '123456789' },
  ],
  email: [
    { name: 'smtp_from', label: 'chan.email.address', placeholder: 'you@example.com' },
    {
      name: 'smtp_password',
      label: 'chan.email.appPassword',
      help: 'chan.email.appPassword.help',
      secret: true,
    },
    { name: 'smtp_to', label: 'chan.email.to', help: 'chan.email.to.help' },
  ],
  ntfy: [
    { name: 'ntfy_topic', label: 'chan.ntfy.topic', help: 'chan.ntfy.topic.help' },
    { name: 'ntfy_server', label: 'chan.ntfy.server', more: true },
    {
      name: 'ntfy_token',
      label: 'chan.ntfy.token',
      help: 'chan.ntfy.token.help',
      secret: true,
      more: true,
    },
    { name: 'ntfy_priority', label: 'chan.priority', options: PRIORITIES, more: true },
  ],
  slack: [
    {
      name: 'slack_webhook_url',
      label: 'chan.slack.url',
      placeholder: 'https://hooks.slack.com/services/…',
      secret: true,
    },
  ],
  mattermost: [
    {
      name: 'mattermost_webhook_url',
      label: 'chan.mattermost.url',
      placeholder: 'https://chat.example.com/hooks/…',
      secret: true,
    },
    {
      name: 'mattermost_channel',
      label: 'chan.mattermost.channel',
      help: 'chan.mattermost.channel.help',
      placeholder: 'town-square',
      more: true,
    },
  ],
  gotify: [
    { name: 'gotify_url', label: 'chan.gotify.url', placeholder: 'https://gotify.example.com' },
    { name: 'gotify_token', label: 'chan.gotify.token', secret: true },
  ],
  apprise: [
    {
      name: 'apprise_url',
      label: 'chan.apprise.url',
      placeholder: 'https://apprise.example.com/notify/…',
      secret: true,
    },
    {
      name: 'apprise_urls',
      label: 'chan.apprise.urls',
      help: 'chan.apprise.urls.help',
      secret: true,
      more: true,
    },
    { name: 'apprise_tag', label: 'chan.apprise.tag', more: true },
  ],
  webhook: [
    {
      name: 'alerts_webhook_url',
      label: 'chan.webhook.url',
      placeholder: 'https://',
      secret: true,
    },
    {
      name: 'alerts_webhook_secret',
      label: 'chan.webhook.secret',
      help: 'chan.webhook.secret.help',
      secret: true,
      more: true,
    },
  ],
};

/** Shown instead of the preset ones when the mail provider is "Other". */
export const SMTP_FIELDS: readonly FieldDef[] = [
  { name: 'smtp_host', label: 'chan.email.host', placeholder: 'smtp.example.com' },
  { name: 'smtp_port', label: 'chan.email.port', placeholder: '587' },
  {
    name: 'smtp_tls',
    label: 'chan.email.security',
    options: [
      ['starttls', 'chan.email.security.starttls'],
      ['ssl', 'chan.email.security.ssl'],
      ['none', 'chan.email.security.none'],
    ],
  },
  { name: 'smtp_user', label: 'chan.email.user' },
  { name: 'smtp_password', label: 'chan.email.password', secret: true },
  { name: 'smtp_from', label: 'chan.email.from', placeholder: 'alerts@example.com' },
  { name: 'smtp_to', label: 'chan.email.to', help: 'chan.email.to.help' },
];

export type MailProvider = 'gmail' | 'icloud' | 'yahoo' | 'fastmail' | 'other';
export const MAIL_PROVIDERS: Record<
  Exclude<MailProvider, 'other'>,
  { name: string; host: string; port: string; tls: string; passwordUrl: string }
> = {
  gmail: {
    name: 'Gmail',
    host: 'smtp.gmail.com',
    port: '465',
    tls: 'ssl',
    passwordUrl: 'https://myaccount.google.com/apppasswords',
  },
  icloud: {
    name: 'iCloud',
    host: 'smtp.mail.me.com',
    port: '587',
    tls: 'starttls',
    passwordUrl: 'https://account.apple.com/account/manage',
  },
  yahoo: {
    name: 'Yahoo',
    host: 'smtp.mail.yahoo.com',
    port: '465',
    tls: 'ssl',
    passwordUrl: 'https://login.yahoo.com/account/security',
  },
  fastmail: {
    name: 'Fastmail',
    host: 'smtp.fastmail.com',
    port: '465',
    tls: 'ssl',
    passwordUrl: 'https://app.fastmail.com/settings/security/apppasswords',
  },
};

/** The provider of the saved mail server; Gmail for a new setup. */
export function mailProvider(host: string | undefined): MailProvider {
  if (!host) return 'gmail';
  const hit = Object.entries(MAIL_PROVIDERS).find(([, p]) => p.host === host.toLowerCase());
  return (hit?.[0] as MailProvider | undefined) ?? 'other';
}

export const NTFY_SERVER = 'https://ntfy.sh';

/** An unguessable topic: on a public ntfy server, whoever knows the name can read it. */
export function randomTopic(): string {
  const abc = 'abcdefghjkmnpqrstuvwxyz23456789';
  // 31 letters: drop the bytes past the last full round so each is equally likely.
  let out = '';
  while (out.length < 16)
    for (const b of crypto.getRandomValues(new Uint8Array(24)))
      if (b < 248 && out.length < 16) out += abc[b % 31];
  return `tickerglass-${out}`;
}

export function splitTopic(url: string): { server: string; topic: string } {
  const clean = url.replace(/\/+$/, '');
  const at = clean.lastIndexOf('/');
  // No topic yet: the last slash is the one of `https://`.
  if (at <= clean.indexOf('://') + 2) return { server: clean, topic: '' };
  return { server: clean.slice(0, at), topic: clean.slice(at + 1) };
}

export type Draft = Record<string, string>;

/** The form as it opens: saved values, and sensible ones for a new setup. */
export function initialDraft(cfg: ChannelConfig): Draft {
  const d: Draft = {};
  for (const f of cfg.fields) if (f.value !== null) d[f.name] = f.value;
  if (cfg.id === 'ntfy') {
    const { server, topic } = d.ntfy_url
      ? splitTopic(d.ntfy_url)
      : { server: NTFY_SERVER, topic: randomTopic() };
    d.ntfy_server = server;
    d.ntfy_topic = topic;
    delete d.ntfy_url;
    // 3 is ntfy's normal priority.
    if (d.ntfy_priority === '3') d.ntfy_priority = '';
  }
  if (cfg.id === 'email') {
    d.smtp_tls ||= 'starttls';
    d.smtp_port ||= '587';
  }
  return d;
}

const fieldSet = (cfg: ChannelConfig, name: string): boolean =>
  !!cfg.fields.find((f) => f.name === name)?.set;

/** What to send for a draft. A secret left blank keeps the saved one, so it is left out. */
export function toValues(
  cfg: ChannelConfig,
  draft: Draft,
  provider: MailProvider = 'other',
): Record<string, string | null> {
  const d: Draft = Object.fromEntries(Object.entries(draft).map(([k, v]) => [k, v.trim()]));
  if (cfg.id === 'ntfy') {
    const server = (d.ntfy_server || NTFY_SERVER).replace(/\/+$/, '');
    d.ntfy_url = d.ntfy_topic ? `${server}/${d.ntfy_topic}` : '';
  }
  if (cfg.id === 'email' && provider !== 'other') {
    const p = MAIL_PROVIDERS[provider];
    d.smtp_host = p.host;
    d.smtp_port = p.port;
    d.smtp_tls = p.tls;
    d.smtp_user = d.smtp_from ?? '';
    // App passwords are shown in groups of four; the spaces are not part of them.
    d.smtp_password = (d.smtp_password ?? '').replace(/\s+/g, '');
  }
  if (cfg.id === 'email' && !d.smtp_to) d.smtp_to = d.smtp_from ?? '';
  const out: Record<string, string | null> = {};
  for (const f of cfg.fields) {
    const v = d[f.name] ?? '';
    if (f.secret && !v && f.set) continue;
    out[f.name] = v || null;
  }
  return out;
}

/** Every required field has a value or a saved secret. */
export function complete(cfg: ChannelConfig, values: Record<string, string | null>): boolean {
  return cfg.fields.every(
    (f) => !f.required || !!values[f.name] || (!(f.name in values) && fieldSet(cfg, f.name)),
  );
}

/** Where a connected channel delivers, for its row: an address, a masked one, or nothing. */
export function destination(cfg: ChannelConfig): string | null {
  const get = (name: string) => {
    const f = cfg.fields.find((x) => x.name === name);
    return f?.value ?? f?.hint ?? null;
  };
  switch (cfg.id) {
    case 'telegram':
      return get('telegram_chat_id');
    case 'email':
      return get('smtp_to');
    case 'ntfy':
      return get('ntfy_url')?.replace(/^https?:\/\//, '') ?? null;
    case 'gotify':
      return get('gotify_url')?.replace(/^https?:\/\//, '') ?? null;
    default:
      return cfg.fields.find((f) => f.hint)?.hint?.replace(/^https?:\/\//, '') ?? null;
  }
}
