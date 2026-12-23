import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { AlertChannels } from '../api/alerts';
import type { ChannelConfig, ChannelField } from '../api/channels';
import { ChannelChips } from './ChannelChips';
import { ChannelForm } from './ChannelForm';
import { ChannelsView } from './ChannelsTab';
import {
  complete,
  destination,
  initialDraft,
  mailProvider,
  offered,
  randomTopic,
  splitTopic,
  toValues,
} from './model';

const f = (name: string, over: Partial<ChannelField> = {}): ChannelField => ({
  name,
  secret: false,
  required: false,
  set: false,
  value: null,
  hint: null,
  ...over,
});
const cfg = (
  id: ChannelConfig['id'],
  fields: ChannelField[],
  source: ChannelConfig['source'] = null,
): ChannelConfig => ({ id, configured: source !== null, source, fields });

const EMAIL = cfg('email', [
  f('smtp_host', { required: true }),
  f('smtp_port'),
  f('smtp_user'),
  f('smtp_password', { secret: true }),
  f('smtp_from', { required: true }),
  f('smtp_to', { required: true }),
  f('smtp_tls'),
]);
const NTFY = cfg('ntfy', [
  f('ntfy_url', { required: true }),
  f('ntfy_token', { secret: true }),
  f('ntfy_priority'),
]);
const TELEGRAM_ON = cfg(
  'telegram',
  [
    f('telegram_bot_token', { secret: true, required: true, set: true }),
    f('telegram_chat_id', { required: true, set: true, value: '42' }),
  ],
  'app',
);

const none = { configured: false, url: null };
const CHANNELS: AlertChannels = {
  webhook: none,
  telegram: { configured: true },
  email: { configured: false, to: null },
  ntfy: none,
  gotify: none,
  apprise: none,
  slack: { configured: true, url: 'https://hooks.slack.com/…' },
  mattermost: none,
};

describe('channel values', () => {
  it('a mail provider fills in the server, and the app password loses its spaces', () => {
    const v = toValues(EMAIL, { smtp_from: ' me@gmail.com ', smtp_password: 'ab cd ef' }, 'gmail');
    expect(v).toEqual({
      smtp_host: 'smtp.gmail.com',
      smtp_port: '465',
      smtp_tls: 'ssl',
      smtp_user: 'me@gmail.com',
      smtp_password: 'abcdef',
      smtp_from: 'me@gmail.com',
      smtp_to: 'me@gmail.com',
    });
    expect(complete(EMAIL, v)).toBe(true);
    expect(complete(EMAIL, toValues(EMAIL, {}, 'gmail'))).toBe(false);
  });

  it('recognises the saved mail server', () => {
    expect(mailProvider('smtp.mail.me.com')).toBe('icloud');
    expect(mailProvider('mail.example.com')).toBe('other');
    expect(mailProvider(undefined)).toBe('gmail');
  });

  it('a new ntfy setup gets an unguessable topic on ntfy.sh', () => {
    const d = initialDraft(NTFY);
    expect(d.ntfy_topic).toMatch(/^tickerglass-[a-z0-9]{16}$/);
    expect(randomTopic()).not.toBe(randomTopic());
    expect(toValues(NTFY, d).ntfy_url).toBe(`https://ntfy.sh/${d.ntfy_topic}`);
    expect(complete(NTFY, toValues(NTFY, { ...d, ntfy_topic: '' }))).toBe(false);
  });

  it('splits a topic address, also under a path or without a topic', () => {
    expect(splitTopic('http://h:80/team/alerts/')).toEqual({
      server: 'http://h:80/team',
      topic: 'alerts',
    });
    expect(splitTopic('https://ntfy.sh')).toEqual({ server: 'https://ntfy.sh', topic: '' });
  });

  it('a saved secret left blank is kept: it is not sent', () => {
    const v = toValues(TELEGRAM_ON, { telegram_chat_id: '43' });
    expect(v).toEqual({ telegram_chat_id: '43' });
    expect(complete(TELEGRAM_ON, v)).toBe(true);
    expect(complete(TELEGRAM_ON, { telegram_chat_id: null })).toBe(false);
  });

  it('shows where a channel delivers without its secrets', () => {
    expect(destination(TELEGRAM_ON)).toBe('42');
    const slack = cfg(
      'slack',
      [f('slack_webhook_url', { secret: true, set: true, hint: 'https://hooks.slack.com/…' })],
      'app',
    );
    expect(destination(slack)).toBe('hooks.slack.com/…');
  });
});

describe('ChannelsView', () => {
  it('groups connected and available channels', () => {
    const html = renderToStaticMarkup(
      <ChannelsView all={[TELEGRAM_ON, NTFY]} onChange={vi.fn()} />,
    );
    const [on, off] = html.split('Available');
    expect(on).toContain('Telegram');
    expect(on).toContain('Send a test to Telegram');
    expect(off).toContain('Set up ntfy');
    expect(off).not.toContain('Send a test');
  });

  it('a channel set by the server cannot be edited', () => {
    const html = renderToStaticMarkup(
      <ChannelsView all={[{ ...TELEGRAM_ON, source: 'env' }]} onChange={vi.fn()} />,
    );
    expect(html).toContain('Set up by whoever runs this server');
    expect(html).not.toContain('Edit Telegram');
  });
});

describe('ChannelForm', () => {
  const form = (c: ChannelConfig) =>
    renderToStaticMarkup(
      <ChannelForm cfg={c} onSaved={vi.fn()} onDone={vi.fn()} onCancel={vi.fn()} />,
    );

  it('email asks for three things unless the provider is Other', () => {
    const html = form(EMAIL);
    expect(html).toContain('App password');
    expect(html).not.toContain('Mail server');
    const other = form({
      ...EMAIL,
      fields: EMAIL.fields.map((x) =>
        x.name === 'smtp_host' ? { ...x, set: true, value: 'mail.example.com' } : x,
      ),
    });
    expect(other).toContain('Mail server');
  });

  it('says a secret is saved instead of showing it', () => {
    expect(form(TELEGRAM_ON)).toContain('Saved. Leave empty to keep it.');
  });
});

describe('ChannelChips', () => {
  const chips = (over: Partial<Parameters<typeof ChannelChips>[0]> = {}) =>
    renderToStaticMarkup(
      <ChannelChips
        channels={CHANNELS}
        selected={() => false}
        onToggle={vi.fn()}
        label="Send to"
        {...over}
      />,
    );

  it('offers connected channels, chosen ones, and those always possible', () => {
    expect(offered(CHANNELS, (id) => id === 'email', ['webhook'])).toEqual([
      'telegram',
      'email',
      'slack',
      'webhook',
    ]);
  });

  it('marks a chosen channel that is not connected; Manage only for admins', () => {
    const html = chips({ selected: (id) => id === 'email' });
    expect(html.match(/chn-chip-missing/g)).toHaveLength(1);
    expect(html).not.toContain('Manage channels');
    expect(chips({ onManage: vi.fn() })).toContain('Manage channels');
  });
});
