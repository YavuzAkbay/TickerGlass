import type { Page } from '@playwright/test';
import { expect, test } from './fixtures';
import { mockMarket, quote } from './market';
import { seedActiveList, type MockServer } from './persistence';

/**
 * D4b SEC filings feed + new-filing alert against mocked `/api/filings` (and the sandbox's
 * `/api/filing-alerts`); nothing here reaches a real backend or SEC.
 */

declare global {
  interface Window {
    chart: import('@tickerglass/engine').Chart;
  }
}

const filing = (over: Record<string, unknown>) => ({
  accession: '0001',
  form: '8-K',
  group: 'current',
  filed: '2026-12-02',
  accepted: '2026-12-02T21:05:00+00:00',
  report_date: '2026-12-01',
  description: 'Current report',
  items: ['2.02', '9.01'],
  url: 'https://www.sec.gov/Archives/edgar/data/1/000100/0001-index.htm',
  doc_url: 'https://www.sec.gov/Archives/edgar/data/1/000100/a8k.htm',
  ...over,
});

const AAPL = {
  symbol: 'AAPL',
  status: 'ok',
  stale: true,
  filings: [
    filing({}),
    filing({
      accession: '0002',
      form: '10-Q',
      group: 'periodic',
      filed: '2026-11-01',
      description: 'Quarterly report',
      items: null,
    }),
    filing({
      accession: 'x0',
      form: 'SC 13G/A',
      group: 'ownership',
      filed: '2026-10-01',
      items: null,
      description: 'Statement of beneficial ownership',
    }),
    filing({
      accession: 'x1',
      form: 'SCHEDULE 13D',
      group: 'ownership',
      filed: '2026-10-02',
      items: null,
      description: 'Beneficial ownership report',
    }),
    filing({
      accession: 'x2',
      form: 'DEF 14A',
      group: 'proxy',
      filed: '2026-10-03',
      items: null,
      description: 'Proxy statement',
    }),
    filing({
      accession: 'x3',
      form: '424B5',
      group: 'offering',
      filed: '2026-10-04',
      items: null,
      description: 'Prospectus supplement',
    }),
    filing({
      accession: 'x4',
      form: '8-K',
      group: 'current',
      filed: '2026-10-05',
      items: null,
      description: 'Current report',
    }),
    filing({
      accession: 'x5',
      form: '10-K',
      group: 'periodic',
      filed: '2026-10-06',
      items: null,
      description: 'Annual report',
    }),
    filing({
      accession: 'x6',
      form: 'SC 13G',
      group: 'ownership',
      filed: '2026-10-07',
      items: null,
      description: 'Beneficial ownership',
    }),
    filing({
      accession: 'x7',
      form: 'PRE 14A',
      group: 'proxy',
      filed: '2026-10-08',
      items: null,
      description: 'Preliminary proxy',
    }),
    filing({
      accession: 'x8',
      form: 'S-3',
      group: 'offering',
      filed: '2026-10-09',
      items: null,
      description: 'Registration statement',
    }),
    filing({
      accession: 'x9',
      form: '8-K',
      group: 'current',
      filed: '2026-10-01',
      items: null,
      description: 'Current report',
    }),
  ],
};

async function mockFilings(page: Page, bodies: Record<string, unknown>) {
  const calls: string[] = [];
  await page.route('**/api/filings/**', (route) => {
    const sym = decodeURIComponent(new URL(route.request().url()).pathname.split('/').pop()!);
    calls.push(sym);
    return route.fulfill({ json: bodies[sym] ?? { symbol: sym, status: 'unsupported' } });
  });
  return calls;
}

async function seedWatchlist(page: Page, server: MockServer) {
  const t = new Date(Date.UTC(2026, 0, 1)).toISOString();
  server.watchlists.set('wl-tech', {
    id: 'wl-tech',
    name: 'Tech',
    revision: 1,
    createdAt: t,
    updatedAt: t,
    items: [
      { type: 'symbol', symbol: 'AAPL' },
      { type: 'symbol', symbol: 'MSFT' },
      { type: 'symbol', symbol: 'NVDA' },
    ],
  });
  server.settings.set('watchlist.prefs', {
    columns: ['last', 'change', 'changePercent'],
    sort: null,
  });
  await seedActiveList(page, 'wl-tech');
}

async function openWatchlists(page: Page) {
  await page.goto('/?feed=synthetic');
  await page.waitForFunction(() => window.chart?.getState() != null);
  const panel = page.getByRole('tabpanel', { name: 'Watchlist', exact: true });
  if (!(await panel.isVisible())) await page.locator('[data-panel="watchlist"]').click();
  await page.getByTestId('nav-open-watchlists').click();
  await expect(page.getByTestId('wlp-root')).toBeVisible();
}

const market = (page: Page) =>
  mockMarket(page, {
    quotes: {
      AAPL: quote('AAPL', 101, 100),
      MSFT: quote('MSFT', 98, 100),
      NVDA: quote('NVDA', 1, 1),
    },
  });

test('filings section: collapsed until opened, chips, labels, safe links, show all, states', async ({
  page,
  server,
}) => {
  await market(page);
  const calls = await mockFilings(page, {
    AAPL,
    MSFT: { symbol: 'MSFT', status: 'not_configured' },
  });
  await seedWatchlist(page, server);
  await openWatchlists(page);

  await page.getByTestId('wlp-row-AAPL').click();
  const section = page.getByTestId('wlp-detail').getByTestId('si-filings');
  await expect(section).toHaveAttribute('data-open', 'false');
  expect(calls).toEqual([]); // collapsed: nothing is asked for

  await section.getByRole('button', { name: /SEC filings/ }).click();
  await expect(section.getByTestId('si-filings-stale')).toBeVisible();
  const rows = section.getByTestId('si-filings-row');
  await expect(rows).toHaveCount(10);
  await expect(rows.first()).toContainText('Results of operations');
  const link = rows.first().getByRole('link').first();
  await expect(link).toHaveAttribute('target', '_blank');
  await expect(link).toHaveAttribute('rel', 'noopener noreferrer');
  await expect(link).toHaveAttribute('href', /a8k\.htm$/);

  await section.getByRole('button', { name: 'Show all 12' }).click();
  await expect(rows).toHaveCount(12);

  await section.getByRole('button', { name: 'Periodic', exact: true }).click();
  await expect(rows).toHaveCount(2);
  await expect(rows.first()).toContainText('Quarterly report');
  await section.getByRole('button', { name: 'Ownership', exact: true }).click();
  await expect(rows).toHaveCount(3);
  await expect(rows.first()).toHaveAttribute('data-form', 'SC 13G/A');

  await page.getByTestId('wlp-row-MSFT').click();
  await expect(section.getByTestId('si-filings-notconfigured')).toContainText(
    'Settings → Server → SEC EDGAR',
  );
  await expect(section.getByTestId('si-filings-bell')).toHaveCount(0);
  await page.getByTestId('wlp-row-NVDA').click();
  await expect(section).toContainText('US-listed');
});

test('bell: create, pause, remove', async ({ page, server }) => {
  await market(page);
  (server.alertChannels as { telegram: unknown }).telegram = { configured: true };
  await mockFilings(page, { AAPL });
  await seedWatchlist(page, server);
  await openWatchlists(page);
  await page.getByTestId('wlp-row-AAPL').click();
  const section = page.getByTestId('wlp-detail').getByTestId('si-filings');
  await section.getByRole('button', { name: /SEC filings/ }).click();

  const bell = section.getByTestId('si-filings-bell');
  await expect(bell).toHaveAttribute('aria-label', 'New-filing alert for AAPL');
  await bell.click();
  const pop = page.getByTestId('si-filings-popover');
  await expect(pop).toBeVisible();
  await expect(pop.getByLabel('Periodic')).toBeChecked();
  await expect(pop.getByLabel('Current', { exact: true })).toBeChecked();
  await expect(pop.getByLabel('Proxy')).not.toBeChecked();
  await pop.getByLabel('Proxy').check();
  await pop.getByLabel('Telegram').check();
  await pop.getByTestId('si-filings-save').click();
  await expect(pop).toHaveCount(0);

  const saved = server.filingAlerts.get('AAPL')!;
  expect(saved.groups).toEqual(['periodic', 'current', 'proxy']);
  expect((saved.notify as Record<string, unknown>).telegram).toBe(true);
  expect(saved.active).toBe(true);
  await expect(bell).toHaveAttribute('aria-label', 'New-filing alert for AAPL: on');

  // Paused (as the alerts panel does): the bell says so.
  await bell.click();
  await pop.getByLabel('Alert is active').uncheck();
  await pop.getByTestId('si-filings-save').click();
  await expect(bell).toHaveAttribute('aria-label', 'New-filing alert for AAPL: paused');

  // Remove from the popover.
  await bell.click();
  await page.getByTestId('si-filings-remove').click();
  expect(server.filingAlerts.has('AAPL')).toBe(false);
  await expect(bell).toHaveAttribute('aria-label', 'New-filing alert for AAPL');
});

test('alerts panel lists filing alerts: toggle and delete', async ({ page, server }) => {
  await market(page);
  const now = new Date().toISOString();
  server.filingAlerts.set('AAPL', {
    id: 'fa-1',
    symbol: 'AAPL',
    groups: ['current', 'periodic'],
    notify: { toast: true, sound: true },
    active: true,
    createdAt: now,
    updatedAt: now,
  });
  await page.goto('/?feed=synthetic');
  await page.waitForFunction(() => window.chart?.store.length > 0);
  await page.locator('[data-panel="alerts"]').click();
  const group = page.getByTestId('al-filings');
  await expect(group).toContainText('AAPL');
  await expect(group).toContainText('Periodic, Current');
  await group.getByLabel('AAPL filing alert active').click();
  await expect.poll(() => server.filingAlerts.get('AAPL')!.active).toBe(false);
  await group.getByRole('button', { name: 'Delete AAPL filing alert' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Delete', exact: true }).click();
  await expect.poll(() => server.filingAlerts.has('AAPL')).toBe(false);
  await expect(group).toHaveCount(0);
});

test('editing an alert that was removed elsewhere drops it with a notice', async ({
  page,
  server,
}) => {
  await market(page);
  await mockFilings(page, { AAPL });
  const now = new Date().toISOString();
  server.filingAlerts.set('AAPL', {
    id: 'fa-1',
    symbol: 'AAPL',
    groups: ['current'],
    notify: { toast: true, sound: true },
    active: true,
    createdAt: now,
    updatedAt: now,
  });
  await seedWatchlist(page, server);
  await openWatchlists(page);
  await page.getByTestId('wlp-row-AAPL').click();
  const section = page.getByTestId('wlp-detail').getByTestId('si-filings');
  await section.getByRole('button', { name: /SEC filings/ }).click();
  const bell = section.getByTestId('si-filings-bell');
  await expect(bell).toHaveAttribute('aria-label', 'New-filing alert for AAPL: on');
  await bell.click();
  const pop = page.getByTestId('si-filings-popover');
  await expect(pop.getByLabel('Periodic')).toBeFocused();
  server.filingAlerts.delete('AAPL');
  await pop.getByLabel('Proxy').check();
  await pop.getByTestId('si-filings-save').click();
  await expect(page.getByText('Filing alert was removed elsewhere')).toBeVisible();
  await expect(bell).toHaveAttribute('aria-label', 'New-filing alert for AAPL');
  await expect(bell).toBeFocused();
});

test('alert log shows a filing entry with its form, item label and link', async ({
  page,
  server,
}) => {
  await market(page);
  server.alertLog.push({
    id: 1,
    alertId: null,
    alertName: 'AAPL filing',
    symbol: 'AAPL',
    interval: '',
    firedAt: new Date().toISOString(),
    barTime: Math.floor(Date.now() / 1000),
    message: 'AAPL filed 8-K · Results of operations',
    kind: 'filing',
    values: {
      form: '8-K',
      group: 'current',
      accession: '0001',
      url: 'https://www.sec.gov/Archives/edgar/data/1/000100/0001-index.htm',
      items: ['2.02', '9.01'],
    },
    delayed: false,
    final: false,
    read: false,
    deliveries: [],
  });
  await page.goto('/?feed=synthetic');
  await page.waitForFunction(() => window.chart?.store.length > 0);
  await page.locator('[data-panel="alerts"]').click();
  await page.getByRole('tab', { name: /^Log/ }).click();
  const entry = page.locator('.al-entry');
  await expect(entry).toContainText('AAPL · 8-K · Results of operations');
  const link = entry.getByRole('link', { name: /filing/ });
  await expect(link).toHaveAttribute('target', '_blank');
  await expect(link).toHaveAttribute('rel', 'noopener noreferrer');
});
