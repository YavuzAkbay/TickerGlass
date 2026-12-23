import type { Page } from '@playwright/test';
import { expect, openChartSettings, test } from './fixtures';
import { mockMarket, quote } from './market';
import { seedActiveList, type MockServer } from './persistence';

/**
 * D4c 13F institutional holders against mocked `/api/holders` and `/api/sec/*`; nothing here
 * reaches a real backend or SEC.
 */

declare global {
  interface Window {
    chart: import('@tickerglass/engine').Chart;
  }
}

const holder = (i: number, over: Record<string, unknown> = {}) => {
  const shares = 5_000_000 - i * 100_000;
  const prev = 4_800_000 - (i % 2 === 0 ? 400_000 : -400_000) * 0.5 - 100_000;
  const change = shares - prev;
  return {
    cik: 1000 + i,
    name: `Manager ${i}`,
    shares,
    value: 900_000_000 - i * 10_000_000,
    prev_shares: prev,
    change,
    change_pct: (change / prev) * 100,
    status: change > 0 ? 'added' : change < 0 ? 'reduced' : 'unchanged',
    ...over,
  };
};

const AAPL = {
  symbol: 'AAPL',
  status: 'ok',
  cusip: '037833100',
  cusip_source: 'name',
  issuer: 'APPLE INC',
  period: '2026-09-30',
  prev_period: '2026-06-30',
  summary: {
    holders: 5200,
    holders_prev: 5100,
    shares: 8_000_000_000,
    shares_prev: 7_900_000_000,
    value: 2_000_000_000_000,
    new: 120,
    closed: 80,
    increased: 2000,
    decreased: 1800,
  },
  holders: [
    ...Array.from({ length: 11 }, (_, i) => holder(i)),
    holder(11, {
      name: 'Fresh Capital',
      status: 'new',
      prev_shares: null,
      change: 1_000_000,
      change_pct: null,
    }),
  ],
  closed: [{ cik: 77, name: 'Gone LP', prev_shares: 400_000 }],
};

async function mockHolders(page: Page, bodies: Record<string, unknown>) {
  const calls: string[] = [];
  await page.route('**/api/holders/**', (route) => {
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

test('holders section: collapsed until opened, summary, chips, show all, states', async ({
  page,
  server,
}) => {
  await market(page);
  const calls = await mockHolders(page, {
    AAPL,
    MSFT: { symbol: 'MSFT', status: 'disabled' },
    NVDA: { symbol: 'NVDA', status: 'unmapped' },
  });
  await seedWatchlist(page, server);
  await openWatchlists(page);

  await page.getByTestId('wlp-row-AAPL').click();
  const section = page.getByTestId('wlp-detail').getByTestId('si-holders');
  await expect(section).toHaveAttribute('data-open', 'false');
  expect(calls).toEqual([]);

  await section.getByRole('button', { name: /Institutional holders/ }).click();
  await expect(section.getByTestId('si-holders-period')).toHaveText('13F · as of Sep 30, 2026');
  await expect(section.getByTestId('si-holders-approx')).toBeVisible();
  await expect(section.getByTestId('si-holders-approx')).toHaveAttribute('title', /issuer name/);
  await expect(section.getByTestId('si-holders-summary')).toContainText('5,200 holders');
  await expect(section.getByTestId('si-holders-summary')).toContainText('120 new');
  const rows = section.getByTestId('si-holders-row');
  await expect(rows).toHaveCount(10);
  await expect(rows.first()).toContainText('Manager 0');
  await expect(rows.first()).toContainText('+500.00K');
  await expect(section.getByRole('table', { name: 'Institutional holders' })).toBeVisible();

  await section.getByRole('button', { name: 'Show all 12' }).click();
  await expect(rows).toHaveCount(12);

  const chips = section.getByRole('group', { name: 'Filter holders' });
  await chips.getByRole('button', { name: 'New', exact: true }).click();
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toContainText('Fresh Capital');
  await expect(rows.first().locator('.si-hold-new')).toHaveText('New');
  await chips.getByRole('button', { name: 'Reduced', exact: true }).click();
  await expect(rows.first()).toHaveAttribute('data-status', 'reduced');
  await chips.getByRole('button', { name: 'Closed', exact: true }).click();
  const closed = section.getByTestId('si-holders-closed-row');
  await expect(closed).toHaveCount(1);
  await expect(closed).toContainText('Gone LP');
  await expect(closed).toContainText('was 400.00K');

  await page.getByTestId('wlp-row-MSFT').click();
  await expect(section.getByTestId('si-holders-disabled')).toContainText(
    'Settings → Server → SEC EDGAR',
  );
  await page.getByTestId('wlp-row-NVDA').click();
  await expect(section.getByTestId('si-holders-unmapped')).toBeVisible();
});

const SERVER_STATUS = {
  version: '0.0.0',
  provider: { id: null, name: null, configured: false, cacheSource: 'x' },
  auth: { enabled: false },
};

test('Server tab: 13F toggle, partial PUT, ingest now with status polling', async ({ page }) => {
  const state = {
    cfg: {
      userAgent: 'Acme Research ops@acme.example',
      source: 'app',
      configured: true,
      locked: false,
      holders: {
        enabled: false,
        period: null,
        prevPeriod: null,
        window: null,
        ingestedAt: null,
        filers: null,
        securities: null,
        running: false,
        error: null,
      },
    },
    puts: [] as unknown[],
    ingests: 0,
    polls: 0,
  };
  await page.route('**/api/sec/config', async (route) => {
    if (route.request().method() === 'PUT') {
      const body = route.request().postDataJSON() as { holders?: boolean };
      state.puts.push(body);
      if (body.holders !== undefined) state.cfg.holders.enabled = body.holders;
    } else if (state.cfg.holders.running) {
      state.polls++;
      if (state.polls >= 1) {
        state.cfg.holders = {
          ...state.cfg.holders,
          running: false,
          period: '2026-09-30',
          filers: 5200,
          securities: 6100,
          ingestedAt: '2026-12-16T10:00:00Z',
        };
      }
    }
    return route.fulfill({ json: state.cfg });
  });
  await page.route('**/api/sec/holders/ingest', (route) => {
    state.ingests++;
    state.cfg.holders.running = true;
    return route.fulfill({ status: 202, json: { started: true } });
  });
  await page.route('**/api/server/status', (route) => route.fulfill({ json: SERVER_STATUS }));
  await page.route('**/api/server/archive', (route) => route.fulfill({ status: 404, json: {} }));
  await page.route('**/api/backups', (route) => route.fulfill({ status: 404, json: {} }));
  await page.goto('/?feed=synthetic');
  await page.waitForFunction(() => window.chart?.store.length > 0);
  await openChartSettings(page);
  const dialog = page.getByRole('dialog', { name: 'Settings' });
  await dialog.getByRole('tab', { name: 'Server' }).click();
  await dialog.getByRole('tab', { name: 'SEC EDGAR' }).click();

  const toggle = dialog.getByLabel('Download 13F holders data');
  await expect(toggle).toBeEnabled();
  await expect(dialog.getByText(/about 200 MB per quarter/)).toBeVisible();
  await expect(dialog.getByTestId('sec-holders-ingest')).toHaveCount(0);
  await toggle.click(); // controlled: flips once the server answers
  await expect(toggle).toBeChecked();
  await expect.poll(() => state.puts.at(-1)).toEqual({ holders: true });
  await expect(dialog.getByTestId('sec-holders-status')).toContainText('No data ingested yet');

  await dialog.getByTestId('sec-holders-ingest').click();
  await expect.poll(() => state.ingests).toBe(1);
  await expect(dialog.getByTestId('sec-holders-status')).toContainText('Ingesting 13F data');
  await expect(dialog.getByTestId('sec-holders-status')).toContainText(
    'Sep 30, 2026 · 5,200 filers · 6,100 securities · ingested 2026-12-16',
    { timeout: 15_000 },
  );
});

test('Server tab: the 13F toggle waits for a User-Agent', async ({ page }) => {
  await page.route('**/api/sec/config', (route) =>
    route.fulfill({
      json: {
        userAgent: null,
        source: 'none',
        configured: false,
        locked: false,
        holders: {
          enabled: false,
          period: null,
          prevPeriod: null,
          window: null,
          ingestedAt: null,
          filers: null,
          securities: null,
          running: false,
          error: null,
        },
      },
    }),
  );
  await page.route('**/api/server/status', (route) => route.fulfill({ json: SERVER_STATUS }));
  await page.route('**/api/server/archive', (route) => route.fulfill({ status: 404, json: {} }));
  await page.route('**/api/backups', (route) => route.fulfill({ status: 404, json: {} }));
  await page.goto('/?feed=synthetic');
  await page.waitForFunction(() => window.chart?.store.length > 0);
  await openChartSettings(page);
  const dialog = page.getByRole('dialog', { name: 'Settings' });
  await dialog.getByRole('tab', { name: 'Server' }).click();
  await dialog.getByRole('tab', { name: 'SEC EDGAR' }).click();
  await expect(dialog.getByLabel('Download 13F holders data')).toBeDisabled();
});
