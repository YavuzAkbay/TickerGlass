import type { Page } from '@playwright/test';
import { expect, openChartSettings, test } from './fixtures';

/** Settings -> Channels against a mocked `/api/alerts/channels*` (nothing reaches a backend). */

type Field = { name: string; secret?: boolean; required?: boolean };
const FIELDS: Record<string, Field[]> = {
  webhook: [
    { name: 'alerts_webhook_url', secret: true, required: true },
    { name: 'alerts_webhook_secret', secret: true },
  ],
  telegram: [
    { name: 'telegram_bot_token', secret: true, required: true },
    { name: 'telegram_chat_id', required: true },
  ],
  email: [
    { name: 'smtp_host', required: true },
    { name: 'smtp_port' },
    { name: 'smtp_user' },
    { name: 'smtp_password', secret: true },
    { name: 'smtp_from', required: true },
    { name: 'smtp_to', required: true },
    { name: 'smtp_tls' },
  ],
  ntfy: [
    { name: 'ntfy_url', required: true },
    { name: 'ntfy_token', secret: true },
    { name: 'ntfy_priority' },
  ],
  gotify: [
    { name: 'gotify_url', required: true },
    { name: 'gotify_token', secret: true, required: true },
    { name: 'gotify_priority' },
  ],
  apprise: [
    { name: 'apprise_url', secret: true, required: true },
    { name: 'apprise_urls', secret: true },
    { name: 'apprise_tag' },
  ],
  slack: [{ name: 'slack_webhook_url', secret: true, required: true }],
  mattermost: [
    { name: 'mattermost_webhook_url', secret: true, required: true },
    { name: 'mattermost_channel' },
  ],
};

async function mockChannels(page: Page) {
  const saved = new Map<string, Record<string, string>>();
  const mock = {
    saved,
    puts: [] as Record<string, unknown>[],
    tests: [] as string[],
    failTest: null as string | null,
  };
  const config = () => ({
    channels: Object.entries(FIELDS).map(([id, fields]) => {
      const v = saved.get(id);
      return {
        id,
        configured: !!v,
        source: v ? 'app' : null,
        fields: fields.map((f) => ({
          name: f.name,
          secret: !!f.secret,
          required: !!f.required,
          set: !!v?.[f.name],
          value: f.secret ? null : (v?.[f.name] ?? null),
          hint: null,
        })),
      };
    }),
  });
  await page.route(
    (url) => url.pathname.startsWith('/api/alerts/channels'),
    async (route) => {
      const req = route.request();
      const [, id, action] = new URL(req.url()).pathname
        .replace('/api/alerts/channels', '')
        .split('/');
      if (!id)
        return route.fulfill({
          json: Object.fromEntries(
            Object.keys(FIELDS).map((k) => [k, { configured: saved.has(k), url: null, to: null }]),
          ),
        });
      if (id === 'config') return route.fulfill({ json: config() });
      if (action === 'chats')
        return route.fulfill({
          json: {
            bot: 'my_bot',
            chats: [
              { id: '4242', title: 'Sam', type: 'private' },
              { id: '-100', title: 'Trading group', type: 'group' },
            ],
          },
        });
      if (action === 'test') {
        mock.tests.push(id);
        return mock.failTest
          ? route.fulfill({ status: 502, json: { detail: mock.failTest } })
          : route.fulfill({ json: { ok: true } });
      }
      if (req.method() === 'DELETE') saved.delete(id);
      else {
        const { values } = req.postDataJSON() as { values: Record<string, string | null> };
        mock.puts.push(values);
        const next = { ...saved.get(id) };
        for (const [k, v] of Object.entries(values))
          if (v === null) delete next[k];
          else next[k] = v;
        saved.set(id, next);
      }
      return route.fulfill({ json: config() });
    },
  );
  return mock;
}

const DIGEST_PREFS = {
  close: false,
  preopen: false,
  preopenTime: '08:30',
  channels: [],
  webhookUrl: null,
  lists: [],
  sections: {},
  ai: false,
};

async function openTab(page: Page, name: string) {
  await page.goto('/?feed=synthetic');
  await page.waitForFunction(
    () => (window as unknown as { chart?: { store: { length: number } } }).chart?.store.length,
  );
  await openChartSettings(page);
  const dialog = page.getByRole('dialog', { name: 'Settings' });
  await dialog.getByRole('tab', { name }).click();
  return dialog;
}

test('Channels: Telegram is set up with the chat finder, then tested, edited and removed', async ({
  page,
}) => {
  const mock = await mockChannels(page);
  await page.route(
    (url) => url.pathname.startsWith('/api/digest/'),
    (route) =>
      route.fulfill({ json: route.request().url().includes('/history') ? [] : DIGEST_PREFS }),
  );
  const dialog = await openTab(page, 'Channels');
  await dialog.getByRole('button', { name: 'Set up Telegram' }).click();
  const row = dialog.getByTestId('chan-telegram');
  const save = row.getByRole('button', { name: 'Save and send test' });
  await expect(save).toBeDisabled();
  await row.getByLabel('Bot token', { exact: true }).fill('123:abc');
  await row.getByRole('button', { name: 'Find my chat' }).click();
  await row.getByRole('radio', { name: 'Trading group' }).click();
  await expect(row.getByLabel('Chat ID', { exact: true }).first()).toHaveValue('-100');
  await save.click();

  await expect(row.getByRole('button', { name: 'Send a test to Telegram' })).toBeVisible();
  await expect(save).toHaveCount(0);
  expect(mock.puts).toEqual([{ telegram_bot_token: '123:abc', telegram_chat_id: '-100' }]);
  expect(mock.tests).toEqual(['telegram']);

  // Editing leaves the saved token alone.
  await row.getByRole('button', { name: 'Edit Telegram' }).click();
  await row.getByRole('textbox', { name: 'Chat ID' }).fill('77');
  await save.click();
  await expect.poll(() => mock.puts.at(-1)).toEqual({ telegram_chat_id: '77' });
  await expect(save).toHaveCount(0);

  // The digest offers it now, and leads back here.
  await dialog.getByRole('tab', { name: 'Digest' }).click();
  await expect(dialog.getByRole('checkbox', { name: 'Telegram' })).toBeVisible();
  await dialog.getByRole('button', { name: 'Manage channels' }).click();
  await row.getByRole('button', { name: 'Edit Telegram' }).click();
  await row.getByRole('button', { name: 'Disconnect' }).click();
  await page
    .getByRole('dialog', { name: 'Disconnect Telegram?' })
    .getByRole('button', { name: 'Disconnect' })
    .click();
  await expect(dialog.getByRole('button', { name: 'Set up Telegram' })).toBeVisible();
  expect(mock.saved.size).toBe(0);
});

test('Channels: a failed test keeps the form open and says why', async ({ page }) => {
  const mock = await mockChannels(page);
  mock.failTest = 'SMTP 535: bad credentials';
  const dialog = await openTab(page, 'Channels');
  await dialog.getByRole('button', { name: 'Set up Email' }).click();
  const row = dialog.getByTestId('chan-email');
  await row.getByLabel('Your email address').fill('me@gmail.com');
  await row.getByLabel('App password', { exact: true }).fill('abcd efgh');
  await row.getByRole('button', { name: 'Save and send test' }).click();
  await expect(row.getByRole('alert')).toContainText('SMTP 535: bad credentials');
  expect(mock.puts[0]).toMatchObject({
    smtp_host: 'smtp.gmail.com',
    smtp_password: 'abcdefgh',
    smtp_to: 'me@gmail.com',
  });
});

test('Channels: opened from an alert, the unsaved alert stays', async ({ page }) => {
  await mockChannels(page);
  await openTab(page, 'Channels');
  await page.keyboard.press('Escape');
  await page.keyboard.press('Alt+a');
  const alert = page.getByRole('dialog', { name: /alert/i });
  await alert.getByText('Notifications', { exact: true }).first().click();
  await alert.getByRole('button', { name: 'Manage channels' }).click();
  const channels = page.getByRole('dialog', { name: 'Channels' });
  await channels.getByRole('button', { name: 'Set up ntfy' }).click();
  await channels.getByRole('button', { name: 'Save and send test' }).click();
  await expect(channels.getByRole('button', { name: 'Send a test to ntfy' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(channels).toHaveCount(0);
  await alert.getByRole('checkbox', { name: 'ntfy' }).check();
  await expect(alert.getByRole('checkbox', { name: 'ntfy' })).toBeChecked();
});
