import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { AlertChannels } from '../api/alerts';
import type { DigestEntry, DigestPrefs } from '../api/digest';
import { translate } from '../i18n';
import { DigestView, type DigestViewProps } from './DigestTab';
import {
  formatDay,
  formatPct,
  formatPrice,
  moveClass,
  serial,
  validPreopenTime,
  withChannel,
  withList,
} from './model';

const t = (key: Parameters<typeof translate>[1], params?: Record<string, string | number>) =>
  translate('en', key, params);

const PREFS: DigestPrefs = {
  close: true,
  preopen: false,
  preopenTime: '08:30',
  channels: ['ntfy'],
  webhookUrl: null,
  lists: [],
  sections: {
    market: true,
    movers: true,
    highs: true,
    earnings: true,
    macro: true,
    alerts: true,
    holdings: false,
  },
  ai: false,
};

const off = { configured: false, url: null };
const CHANNELS: AlertChannels = {
  webhook: off,
  telegram: { configured: false },
  email: { configured: false, to: null },
  ntfy: { configured: true, url: 'https://ntfy.example/…' },
  gotify: off,
  apprise: off,
  slack: { configured: true, url: 'https://hooks.example/…' },
  mattermost: off,
};

const ENTRY: DigestEntry = {
  id: 1,
  edition: 'close',
  day: '2026-12-16',
  createdAt: '2026-12-16T22:30:00Z',
  subject: 'TickerGlass close digest · 2026-12-16',
  body: 'TickerGlass close digest · 2026-12-16\n\nMarket\nSPY +0.45%',
  sections: { market: 2 },
  status: 'queued',
  deliveries: [{ channel: 'ntfy', status: 'sent', error: null }],
};

const view = (over: Partial<DigestViewProps> = {}) =>
  renderToStaticMarkup(
    <DigestView
      t={t}
      prefs={PREFS}
      timeDraft="08:30"
      webhookDraft=""
      timeError={null}
      webhookError={null}
      saving={false}
      channels={CHANNELS}
      lists={[{ id: 'w1', name: 'Tech' }]}
      history={[]}
      preview={null}
      edition="close"
      busy={null}
      writing={false}
      error={null}
      onEdition={vi.fn()}
      onChange={vi.fn()}
      onTimeDraft={vi.fn()}
      onTimeCommit={vi.fn()}
      onWebhookDraft={vi.fn()}
      onWebhookCommit={vi.fn()}
      onPreview={vi.fn()}
      onSend={vi.fn()}
      {...over}
    />,
  );

describe('DigestView', () => {
  const channel = (html: string, label: string) =>
    html.split('<label').find((part) => part.includes(`<span>${label}</span>`));

  it('offers the connected channels, with the chosen ones checked', () => {
    const html = view();
    expect(channel(html, 'ntfy')).toContain('checked=""');
    expect(channel(html, 'Slack')).not.toContain('checked=""');
    expect(channel(html, 'Telegram')).toBeUndefined();
    expect(html).toContain('Tech');
  });

  it('keeps a chosen channel that is no longer connected, so it can be switched off', () => {
    const html = view({ prefs: { ...PREFS, channels: ['telegram'] } });
    expect(channel(html, 'Telegram')).toContain('checked=""');
    expect(html).toContain('Not connected');
  });

  it('without a channel, leads to the channel settings (admins only)', () => {
    const channels = Object.fromEntries(
      Object.keys(CHANNELS).map((k) => [k, { configured: false }]),
    ) as unknown as AlertChannels;
    const prefs = { ...PREFS, channels: [] };
    expect(view({ channels, prefs, onManageChannels: vi.fn() })).toContain('Set up a channel');
    expect(view({ channels, prefs })).toContain('Ask an administrator');
  });

  it('keeps holdings off by default and shows the privacy hint', () => {
    const html = view();
    expect(html).toContain('Holdings day move');
    expect(html).toContain('Off by default');
  });

  it('has the economic events toggle, on unless switched off', () => {
    const toggle = (sections: DigestPrefs['sections']) =>
      view({ prefs: { ...PREFS, sections } })
        .split('<label')
        .find((part) => part.includes('Economic events'));
    const { macro: _macro, ...stored } = PREFS.sections;
    expect(toggle(PREFS.sections)).toContain('checked=""');
    expect(toggle(stored as DigestPrefs['sections'])).toContain('checked=""');
    expect(toggle({ ...PREFS.sections, macro: false })).not.toContain('checked=""');
  });

  const content = {
    title: 'Market close',
    date: 'Wed 16 Dec 2026',
    headline: 'S&P 500 +0.45%',
    summary: null,
    sections: [
      {
        key: 'movers',
        title: 'Watchlist movers',
        note: null,
        groups: [
          {
            label: 'Crypto',
            kind: 'moves' as const,
            rows: [{ symbol: 'BTC-USD', name: 'Bitcoin', price: 88123.4, pct: -3.06 }],
            total: 3,
          },
        ],
      },
    ],
  };

  it('lays out structured digests and keeps the text of older ones', () => {
    const html = view({
      history: [
        { ...ENTRY, content },
        { ...ENTRY, id: 2, content: null },
      ],
    });
    expect(html).toContain('Bitcoin<small>BTC-USD</small>');
    expect(html).toContain('88,123');
    expect(html).toContain('dgc-pct down">-3.06%');
    expect(html).toContain('2 more');
    expect(html.match(/<pre/g)).toHaveLength(1);
  });

  it('says that the AI is writing and blocks a second send', () => {
    expect(view()).not.toContain('The AI is writing');
    const html = view({ writing: true });
    expect(html).toContain('The AI is writing');
    expect(html.split('Send now')[0]?.split('<button').at(-1)).toContain('disabled=""');
  });

  it('formats moves and prices like the server', () => {
    expect([0.4123, 312.4, 1088.25, 88123.4, null].map(formatPrice)).toEqual([
      '0.4123',
      '312.40',
      '1,088.25',
      '88,123',
      '',
    ]);
    expect([2.7, -0.1].map(formatPct)).toEqual(['+2.70%', '-0.10%']);
    expect([0.004, 0.01, -0.01].map(moveClass)).toEqual(['flat', 'up', 'down']);
  });

  it('shows the preview text and the edition pills', () => {
    const html = view({
      preview: {
        edition: 'close',
        day: '2026-12-16',
        subject: 'S',
        body: 'Up: NVDA +4.20%',
        sections: {},
        aiSkipped: false,
      },
    });
    expect(html).toContain('Up: NVDA +4.20%');
    expect(html).toContain('wl-seg');
    expect(html).toContain('aria-checked="true"');
  });

  it('says the AI summary comes with the sent digest, not the preview', () => {
    const html = view({
      preview: {
        edition: 'close',
        day: '2026-12-16',
        subject: 'S',
        body: 'b',
        sections: {},
        aiSkipped: true,
      },
    });
    expect(html).toContain('The AI summary is added when the digest is sent.');
  });

  it('disables Send now while a save is in flight', () => {
    expect(view({ saving: true })).toMatch(/<button[^>]*disabled=""[^>]*>Send now/);
    expect(view({ saving: false })).not.toMatch(/<button[^>]*disabled=""[^>]*>Send now/);
  });

  it('shows field errors next to the time and webhook fields', () => {
    const html = view({ webhookError: 'webhookUrl: destination not allowed', timeError: 'late' });
    expect(html).toContain('webhookUrl: destination not allowed');
    expect(html).toContain('late');
    expect(html).toContain('max="11:59"');
  });

  it('lists recent digests with their delivery state', () => {
    const html = view({ history: [ENTRY] });
    expect(html).toContain('Close · 16 Dec 2026');
    expect(html).toContain('Sent');
    expect(html).toContain('SPY +0.45%');
    expect(view({ history: [{ ...ENTRY, status: 'nochannel', deliveries: [] }] })).toContain(
      'No channel',
    );
    expect(
      view({
        history: [{ ...ENTRY, deliveries: [{ channel: 'ntfy', status: 'failed', error: 'x' }] }],
      }),
    ).toContain('1 failed');
  });

  it('disables the time input until pre-open is on', () => {
    expect(view()).toMatch(/id="digest-time"[^>]*disabled/);
    expect(view({ prefs: { ...PREFS, preopen: true } })).not.toMatch(
      /id="digest-time"[^>]*disabled/,
    );
  });
});

describe('save helpers', () => {
  it('accepts only HH:MM before noon', () => {
    expect(validPreopenTime('08:30')).toBe(true);
    expect(validPreopenTime('11:59')).toBe(true);
    expect(validPreopenTime('12:00')).toBe(false);
    expect(validPreopenTime('8:30')).toBe(false);
    expect(validPreopenTime('')).toBe(false);
  });

  it('runs saves one after another, in order, and survives a failure', async () => {
    const run = serial();
    const log: string[] = [];
    const slow =
      (name: string, ms: number, fail = false) =>
      () =>
        new Promise<string>((resolve, reject) =>
          setTimeout(() => {
            log.push(name);
            if (fail) reject(new Error(name));
            else resolve(name);
          }, ms),
        );
    const a = run(slow('a', 20));
    const b = run(slow('b', 1, true));
    const c = run(slow('c', 1));
    await expect(a).resolves.toBe('a');
    await expect(b).rejects.toThrow('b');
    await expect(c).resolves.toBe('c');
    expect(log).toEqual(['a', 'b', 'c']);
  });
});

describe('model', () => {
  it('toggles members without duplicates', () => {
    expect(withChannel(['ntfy'], 'slack', true)).toEqual(['ntfy', 'slack']);
    expect(withChannel(['ntfy', 'slack'], 'ntfy', false)).toEqual(['slack']);
    expect(withList(['a'], 'a', true)).toEqual(['a']);
    expect(withList(['a'], 'a', false)).toEqual([]);
  });

  it('formats a calendar day without a time zone shift', () => {
    expect(formatDay('2026-12-16')).toBe('16 Dec 2026');
    expect(formatDay('nonsense')).toBe('nonsense');
  });
});
