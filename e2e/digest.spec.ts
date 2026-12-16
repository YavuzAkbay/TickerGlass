import type { Page, Route } from '@playwright/test';
import { expect, openChartSettings, test } from './fixtures';

/**
 * Settings -> Digest against a mocked `/api/digest` (the user-data sandbox does not know the
 * endpoint; nothing here reaches a real backend).
 */

interface DigestMock {
  prefs: Record<string, unknown>;
  puts: Record<string, unknown>[];
  /** Refuse a PUT that sets a webhook, like the server's SSRF guard. */
  refuseWebhook: boolean;
  previews: string[];
  sends: string[];
}

const BODY = [
  'TickerGlass close digest · 2026-12-16',
  '',
  'Market',
  'S&P 500: 62% above 50-day · 58% above 200-day · adv/dec 310/190 · new highs/lows 24/6',
  'SPY +0.45% · QQQ +0.80% · IWM -0.10%',
  '',
  'Watchlist movers',
  'Up: NVDA +4.20%, AAPL +2.10%',
  'Down: TSLA -3.50%',
].join('\n');

const DEFAULTS = {
  close: false,
  preopen: false,
  preopenTime: '08:30',
  channels: [],
  webhookUrl: null,
  lists: [],
  sections: {
    market: true,
    movers: true,
    highs: true,
    earnings: true,
    alerts: true,
    holdings: false,
  },
  ai: false,
};

async function mockDigest(page: Page): Promise<DigestMock> {
  const mock: DigestMock = {
    prefs: { ...DEFAULTS },
    puts: [],
    refuseWebhook: false,
    previews: [],
    sends: [],
  };
  const entry = {
    id: 1,
    edition: 'close',
    day: '2026-12-15',
    createdAt: '2026-12-15T22:30:00Z',
    subject: 'TickerGlass close digest · 2026-12-15',
    body: 'TickerGlass close digest · 2026-12-15\n\nMarket\nSPY +0.10%',
    sections: { market: 2 },
    status: 'queued',
    deliveries: [{ channel: 'ntfy', status: 'sent', error: null }],
  };
  await page.route('**/api/digest/**', async (route: Route) => {
    const req = route.request();
    const url = new URL(req.url());
    const path = url.pathname.replace('/api/digest', '');
    if (path === '/prefs' && req.method() === 'GET') return route.fulfill({ json: mock.prefs });
    if (path === '/prefs' && req.method() === 'PUT') {
      if (mock.refuseWebhook && req.postDataJSON().webhookUrl)
        return route.fulfill({
          status: 422,
          json: { detail: 'webhookUrl: destination not allowed' },
        });
      mock.prefs = req.postDataJSON();
      mock.puts.push(mock.prefs);
      return route.fulfill({ json: mock.prefs });
    }
    if (path === '/history') return route.fulfill({ json: [entry] });
    if (path === '/preview') {
      mock.previews.push(url.searchParams.get('edition') ?? '');
      return route.fulfill({
        json: {
          edition: 'close',
          day: '2026-12-16',
          subject: 'TickerGlass close digest · 2026-12-16',
          body: BODY,
          sections: { market: 2, movers: 2 },
          aiSkipped: false,
        },
      });
    }
    if (path === '/send-now') {
      mock.sends.push(url.searchParams.get('edition') ?? '');
      return route.fulfill({ json: { ...entry, id: 2 } });
    }
    return route.fulfill({ status: 404, json: { detail: 'e2e: unexpected digest call' } });
  });
  return mock;
}

async function openDigest(page: Page) {
  await page.goto('/?feed=synthetic');
  await page.waitForFunction(
    () => (window as unknown as { chart?: { store: { length: number } } }).chart?.store.length,
  );
  await openChartSettings(page);
  const dialog = page.getByRole('dialog', { name: 'Settings' });
  await dialog.getByRole('tab', { name: 'Digest' }).click();
  return dialog;
}

test('Digest tab: editions are saved, a preview shows the text, send now queues it', async ({
  page,
}) => {
  const mock = await mockDigest(page);
  const dialog = await openDigest(page);

  // Only channels the server has configured are offered (the sandbox has none).
  await expect(dialog.getByText('Holdings day move')).toBeVisible();
  await dialog.getByRole('checkbox', { name: /After the close/ }).check();
  await expect.poll(() => mock.puts.length).toBe(1);
  expect(mock.puts[0]).toMatchObject({ close: true, preopen: false });

  await dialog.getByRole('button', { name: 'Preview' }).click();
  const body = dialog.getByLabel('Digest preview');
  await expect(body).toContainText('Up: NVDA +4.20%, AAPL +2.10%');
  expect(mock.previews).toEqual(['close']);

  // Pre-open pill switches the edition and clears the stale preview.
  await dialog.getByRole('radio', { name: 'Pre-open' }).click();
  await expect(body).toHaveCount(0);
  await dialog.getByRole('button', { name: 'Send now' }).click();
  // Sending asks first; cancelling sends nothing.
  const confirm = page.getByRole('dialog', { name: 'Send the digest now?' });
  await confirm.getByRole('button', { name: 'Cancel' }).click();
  expect(mock.sends).toEqual([]);
  await dialog.getByRole('button', { name: 'Send now' }).click();
  await confirm.getByRole('button', { name: 'Send now' }).click();
  await expect.poll(() => mock.sends).toEqual(['preopen']);

  // Recent digests expand to their text.
  const entry = dialog.locator('.dg-entry').first();
  await entry.locator('summary').click();
  await expect(entry).toContainText('SPY +0.10%');
});

test('Digest tab: dark screenshot with a preview open', async ({ page }) => {
  await mockDigest(page);
  const dialog = await openDigest(page);
  await dialog.getByRole('button', { name: 'Preview' }).click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await expect(dialog.getByLabel('Digest preview')).toBeVisible();
  await dialog.getByLabel('Digest preview').scrollIntoViewIfNeeded();
  await page.screenshot({ path: process.env.DIGEST_SHOT ?? '/tmp/tg-digest.png' });
});

test('Digest tab: a refused webhook shows its error next to the field and reverts', async ({
  page,
}) => {
  const mock = await mockDigest(page);
  mock.refuseWebhook = true;
  const dialog = await openDigest(page);
  const field = dialog.getByLabel('Your own webhook');
  await field.fill('http://10.0.0.5/hook');
  await field.blur();
  await expect(dialog.getByText('webhookUrl: destination not allowed')).toBeVisible();
  // What the user typed stays so it can be fixed; the saved value is still empty.
  await expect(field).toHaveValue('http://10.0.0.5/hook');
  expect(mock.prefs.webhookUrl).toBeNull();
});

test('Digest tab: a pre-open time at or after noon is refused before it is sent', async ({
  page,
}) => {
  const mock = await mockDigest(page);
  const dialog = await openDigest(page);
  await dialog.getByRole('checkbox', { name: /Before the open/ }).check();
  await expect.poll(() => mock.puts.length).toBe(1);
  await dialog.getByLabel('Before-the-open time').fill('13:00');
  await dialog.getByLabel('Before-the-open time').blur();
  await expect(dialog.getByText('Use a time before 12:00')).toBeVisible();
  expect(mock.puts.length).toBe(1);
});
