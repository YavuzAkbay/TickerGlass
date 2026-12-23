import type { Page, Route } from '@playwright/test';
import { expect, openChartSettings, test } from './fixtures';

/**
 * Settings -> Digest against a mocked `/api/digest` (the user-data sandbox does not know the
 * endpoint; nothing here reaches a real backend).
 */

interface DigestMock {
  /** History reads that still answer `pending` after a send. */
  pendingReads: number;
  /** Status reads that still answer `writing` after a send; null sends without AI. */
  writingReads: number | null;
  prefs: Record<string, unknown>;
  puts: Record<string, unknown>[];
  /** Refuse a PUT that sets a webhook, like the server's SSRF guard. */
  refuseWebhook: boolean;
  previews: string[];
  /** Answers the history instead of the single default entry. */
  history: Record<string, unknown>[] | null;
  closeAfter: string | null;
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

const move = (symbol: string, name: string, price: number, pct: number) => ({
  symbol,
  name,
  price,
  pct,
});
const CONTENT = {
  title: 'Market close',
  date: 'Wed 16 Dec 2026',
  headline: 'S&P 500 +0.45%, 310 stocks rose and 190 fell',
  summary: null,
  sections: [
    {
      key: 'market',
      title: 'Market',
      note: null,
      groups: [
        { label: null, kind: 'moves', rows: [move('SPY', 'S&P 500', 681.2, 0.45)], total: 1 },
        {
          label: 'S&P 500 breadth',
          kind: 'stats',
          rows: [{ label: 'Rising / falling', value: '310 / 190' }],
          total: 1,
        },
      ],
    },
    {
      key: 'movers',
      title: 'Watchlist movers',
      note: null,
      groups: [
        {
          label: 'Stocks and ETFs',
          kind: 'moves',
          rows: [move('NVDA', 'Nvidia', 180.55, 4.2), move('TSLA', 'Tesla', 431.9, -3.5)],
          total: 9,
        },
      ],
    },
  ],
};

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
    pendingReads: 0,
    writingReads: null,
    prefs: { ...DEFAULTS },
    puts: [],
    refuseWebhook: false,
    previews: [],
    history: null,
    closeAfter: new Date(Date.now() + 86_400_000).toISOString(),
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
    if (path === '/schedule')
      return route.fulfill({
        json: {
          timeZone: 'America/New_York',
          preopenAt: new Date(Date.now() + 5 * 86_400_000).toISOString(),
          closeAfter: mock.closeAfter,
          closeRunning: false,
        },
      });
    if (path === '/history' && mock.history) return route.fulfill({ json: mock.history });
    if (path === '/history') {
      const pending = mock.sends.length > 0 && mock.pendingReads-- > 0;
      const deliveries = pending
        ? [{ ...entry.deliveries[0], status: 'pending' }]
        : entry.deliveries;
      return route.fulfill({ json: [{ ...entry, deliveries }] });
    }
    if (path === '/preview') {
      mock.previews.push(url.searchParams.get('edition') ?? '');
      return route.fulfill({
        json: {
          edition: 'close',
          day: '2026-12-16',
          subject: 'TickerGlass close digest · 2026-12-16',
          body: BODY,
          content: CONTENT,
          sections: { market: 2, movers: 2 },
          aiSkipped: false,
        },
      });
    }
    if (path === '/send-now' && req.method() === 'GET') {
      if (mock.writingReads === null || mock.sends.length === 0)
        return route.fulfill({ json: null });
      const status = mock.writingReads-- > 0 ? 'writing' : 'sent';
      const summary = status === 'sent';
      return route.fulfill({ json: { edition: 'close', day: '2026-12-16', status, summary } });
    }
    if (path === '/send-now' && mock.writingReads !== null) {
      mock.sends.push(url.searchParams.get('edition') ?? '');
      const json = { edition: 'close', day: '2026-12-16', status: 'writing', summary: false };
      return route.fulfill({ status: 202, json });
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
  mock.pendingReads = 1;
  const dialog = await openDigest(page);

  // The sandbox has no channel: the tab leads to the channel settings.
  await expect(dialog.getByRole('button', { name: 'Set up a channel' })).toBeVisible();
  await expect(dialog.getByText('Holdings day move')).toBeVisible();
  await dialog.getByRole('checkbox', { name: /After the close/ }).check();
  await expect.poll(() => mock.puts.length).toBe(1);
  expect(mock.puts[0]).toMatchObject({ close: true, preopen: false });

  await dialog.getByRole('button', { name: 'Preview' }).click();
  const body = dialog.getByLabel('Digest preview');
  await expect(body).toContainText('Nvidia');
  await expect(body).toContainText('+4.20%');
  await expect(body).toContainText('7 more');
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

  // The status follows the delivery; older digests expand to their text.
  const entry = dialog.locator('.dg-entry').first();
  await expect(entry).toContainText('Sending');
  await expect(entry).toContainText('Sent', { timeout: 10_000 });
  await entry.locator('summary').click();
  await expect(entry).toContainText('SPY +0.10%');
});

test('Digest tab: a send with the AI summary goes on in the background', async ({ page }) => {
  const mock = await mockDigest(page);
  mock.writingReads = 1;
  const dialog = await openDigest(page);
  await dialog.getByRole('button', { name: 'Send now' }).click();
  await page
    .getByRole('dialog', { name: 'Send the digest now?' })
    .getByRole('button', { name: 'Send now' })
    .click();
  await expect(dialog.getByText('The AI is writing the summary')).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'Send now' })).toBeDisabled();
  await expect(page.getByText('Digest queued')).toBeVisible({ timeout: 10_000 });
  await expect(dialog.getByRole('button', { name: 'Send now' })).toBeEnabled();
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

const digest = (id: number, day: string, headline: string, extra: object = {}) => ({
  id,
  edition: id % 2 ? 'close' : 'preopen',
  day,
  createdAt: `${day}T22:30:00Z`,
  subject: headline,
  body: headline,
  content: { ...CONTENT, headline },
  sections: { market: 2 },
  status: 'queued',
  deliveries: [{ channel: 'email', status: 'sent', error: null }],
  ...extra,
});

async function openPanel(page: Page) {
  await page.goto('/?feed=synthetic');
  await page.waitForFunction(
    () => (window as unknown as { chart?: { store: { length: number } } }).chart?.store.length,
  );
  await page.locator('#nav-tab-digest').click();
  return page.getByRole('tabpanel', { name: 'Digest' });
}

test('Digest panel: reads the newest digest, steps to older ones, opens a symbol', async ({
  page,
}) => {
  const mock = await mockDigest(page);
  mock.prefs = { ...DEFAULTS, close: true };
  mock.history = [
    digest(3, '2026-12-16', 'Stocks rose'),
    digest(2, '2026-12-16', 'Quiet morning'),
    digest(1, '2026-12-15', 'Stocks fell', {
      deliveries: [{ channel: 'email', status: 'failed', error: 'mailbox full' }],
    }),
  ];
  // This browser has seen the digest of the day before.
  await page.addInitScript(() => {
    if (!localStorage.getItem('tickerglass-digest-seen'))
      localStorage.setItem('tickerglass-digest-seen', '2026-12-15T22:30:00Z');
  });
  await page.goto('/?feed=synthetic');
  const dot = page.locator('#nav-tab-digest .nav-dot');
  await expect(dot).toBeVisible();

  const panel = await openPanel(page);
  await expect(panel.locator('.dgc-headline')).toHaveText('Stocks rose');
  await expect(dot).toHaveCount(0);
  await expect(panel.getByText(/Next: After the close, tomorrow .* or later/)).toBeVisible();
  await page.waitForTimeout(400);
  await page.screenshot({ path: '/tmp/tg-digest-read.png' });

  await panel.getByRole('button', { name: 'Older digest' }).click();
  await expect(panel.locator('.dgc-headline')).toHaveText('Quiet morning');
  await panel.getByRole('button', { name: /15 Dec 2026/ }).click();
  await expect(panel.locator('.dgc-headline')).toHaveText('Stocks fell');
  await expect(panel.getByText('mailbox full')).toBeVisible();
  await expect(panel.getByRole('button', { name: 'Older digest' })).toBeDisabled();

  await panel.getByRole('button', { name: /Nvidia/ }).click();
  await expect(page.getByRole('img', { name: /^Chart: NVDA/ })).toBeVisible();
});

test('Digest panel: an empty panel leads to the schedule, where switches save', async ({
  page,
}) => {
  const mock = await mockDigest(page);
  mock.history = [];
  mock.closeAfter = null;
  const panel = await openPanel(page);
  await panel.getByRole('button', { name: 'Set up the digest' }).click();
  await panel.getByRole('switch', { name: 'Before the open' }).check();
  await expect.poll(() => mock.puts.at(-1)).toMatchObject({ preopen: true, close: false });
  await expect(panel.getByText('New York time')).toBeVisible();
  // Trying a digest out belongs to the settings.
  await expect(panel.getByRole('button', { name: /Preview|Send now/ })).toHaveCount(0);
  // Without a nightly price update the close digest never comes: say so.
  await panel.getByRole('switch', { name: 'After the close' }).check();
  await expect(panel.getByText(/no digest is sent after the close/)).toBeVisible();
  await page.screenshot({ path: '/tmp/tg-digest-schedule.png' });

  // A change in the settings shows in the panel behind them.
  await panel.getByRole('button', { name: 'More digest settings' }).click();
  const dialog = page.getByRole('dialog', { name: 'Settings' });
  await dialog.getByRole('checkbox', { name: /After the close/ }).uncheck();
  await expect.poll(() => mock.puts.at(-1)).toMatchObject({ close: false });
  await page.keyboard.press('Escape');
  await expect(panel.getByRole('switch', { name: 'After the close' })).not.toBeChecked();
});

test('Digest panel: phone sheet', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 800 });
  const mock = await mockDigest(page);
  mock.history = [digest(1, '2026-12-16', 'Stocks rose')];
  await page.goto('/?feed=synthetic');
  await page.getByRole('button', { name: 'More sections' }).click();
  await page
    .getByRole('menuitemcheckbox', { name: 'Digest' })
    .or(page.getByRole('menuitem', { name: 'Digest' }))
    .click();
  await expect(page.locator('.nav-panel.sheet .dgc-headline')).toHaveText('Stocks rose');
  await page.waitForTimeout(500);
  await page.screenshot({ path: '/tmp/tg-digest-phone.png' });
});

test('Digest panel: a chosen channel that was disconnected counts as none', async ({ page }) => {
  const mock = await mockDigest(page);
  mock.prefs = { ...DEFAULTS, close: true, channels: ['email'] };
  const panel = await openPanel(page);
  await panel.getByRole('tab', { name: 'Schedule' }).click();
  await expect(panel.locator('.chn-chip-missing')).toHaveText('Email');
  await expect(panel.getByText(/Without a connected channel/)).toBeVisible();
  await page.waitForTimeout(400);
  await page.screenshot({ path: '/tmp/tg-digest-off.png' });
});
