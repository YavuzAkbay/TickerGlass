import type { Page } from '@playwright/test';
import { expect, openChartSettings, test } from './fixtures';
import { mockMarket, quote } from './market';
import { seedActiveList, type MockServer } from './persistence';

/**
 * D4a insider trades against a mocked `/api/insiders` and `/api/sec/config` (the user-data
 * sandbox does not know them; nothing here reaches a real backend or SEC).
 */

declare global {
  interface Window {
    chart: import('@tickerglass/engine').Chart;
  }
}

interface EngineProbe {
  markerGroups: Map<string, { id: string; text?: string; tooltip?: string }[]>;
}

const trade = (over: Record<string, unknown>) => ({
  accession: '0001',
  filed: '2026-12-02',
  date: '2026-12-01',
  t: 1764547200,
  owner: 'Jane Doe',
  role: 'CEO',
  code: 'P',
  acquired: true,
  shares: 1000,
  price: 10,
  value: 10000,
  owned_after: 5000,
  derivative: false,
  url: 'https://www.sec.gov/Archives/edgar/data/1/000100',
  ...over,
});

const SUMMARY = {
  days: 90,
  buys: 1,
  sells: 1,
  buy_shares: 1000,
  sell_shares: 200,
  buy_value: 10000,
  sell_value: 4000,
  net_value: 6000,
  buyers: 1,
  sellers: 1,
};

/** Answers `/api/insiders/{symbol}` from `bodies` (keyed by symbol); records the calls. */
async function mockInsiders(page: Page, bodies: Record<string, unknown>) {
  const calls: string[] = [];
  await page.route('**/api/insiders/**', (route) => {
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

test('insider section: collapsed until opened, summary, filter, safe link, other states', async ({
  page,
  server,
}) => {
  await mockMarket(page, {
    quotes: {
      AAPL: quote('AAPL', 101, 100),
      MSFT: quote('MSFT', 98, 100),
      NVDA: quote('NVDA', 1, 1),
    },
  });
  const calls = await mockInsiders(page, {
    AAPL: {
      symbol: 'AAPL',
      status: 'ok',
      stale: true,
      trades: [
        trade({}),
        trade({
          accession: '0002',
          code: 'S',
          acquired: false,
          shares: 200,
          price: 20,
          value: 4000,
          owner: 'John Roe',
          role: 'CFO',
        }),
        trade({ accession: '0003', code: 'A', owner: 'Grant Person', value: null, price: null }),
      ],
      summary: SUMMARY,
    },
    MSFT: { symbol: 'MSFT', status: 'not_configured' },
  });
  await seedWatchlist(page, server);
  await openWatchlists(page);

  await page.getByTestId('wlp-row-AAPL').click();
  const detail = page.getByTestId('wlp-detail');
  const section = detail.getByTestId('si-insiders');
  await expect(section).toHaveAttribute('data-open', 'false');
  expect(calls).toEqual([]); // collapsed: nothing is asked for

  await section.getByRole('button', { name: /Insider trades/ }).click();
  await expect(section.getByTestId('si-insiders-summary')).toContainText('Net buying $6.00K (90d)');
  await expect(section.getByTestId('si-insiders-stale')).toBeVisible();
  const rows = section.getByTestId('si-insiders-row');
  await expect(rows).toHaveCount(2); // open-market only
  const link = rows.first().getByRole('link');
  await expect(link).toHaveAttribute('target', '_blank');
  await expect(link).toHaveAttribute('rel', 'noopener noreferrer');

  await section.getByTestId('si-insiders-filter').click();
  await expect(rows).toHaveCount(3);
  await expect(section.getByTestId('si-insiders-table')).toContainText('Grant Person');

  // A symbol without SEC set-up explains it (this e2e user is an admin).
  await page.getByTestId('wlp-row-MSFT').click();
  await expect(section.getByTestId('si-insiders-notconfigured')).toContainText(
    'Settings → Server → SEC EDGAR',
  );
  // Non-US / unknown: plain unsupported line.
  await page.getByTestId('wlp-row-NVDA').click();
  await expect(section).toContainText('US-listed');
});

test('insider chart markers follow the Markers tab toggle and are off by default', async ({
  page,
}) => {
  const calls = await mockInsiders(page, {});
  await page.goto('/?feed=synthetic');
  await page.waitForFunction(() => window.chart?.store.length > 0);
  const times = await page.evaluate(() => {
    const s = window.chart.store;
    return { a: s.time[s.length - 6]!, b: s.time[s.length - 3]! };
  });
  const symbol = await page.evaluate(() => window.chart.getState().symbol);
  await page.unroute('**/api/insiders/**');
  await page.route('**/api/insiders/**', (route) =>
    route.fulfill({
      json: {
        symbol,
        status: 'ok',
        trades: [
          trade({ t: times.a, accession: 'b1' }),
          trade({ t: times.b, accession: 's1', code: 'S', acquired: false, value: 5000 }),
        ],
        summary: SUMMARY,
      },
    }),
  );
  const ids = () =>
    page.evaluate(
      () =>
        (window.chart as unknown as EngineProbe).markerGroups.get('insiders')?.map((m) => m.text) ??
        [],
    );
  expect(await ids()).toEqual([]);
  expect(calls).toEqual([]);

  await openChartSettings(page);
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('tab', { name: 'Markers' }).click();
  await dialog.getByLabel(/^Insider buys and sells/).check();
  await expect.poll(ids).toEqual(['B', 'S']);
  await dialog.getByLabel(/^Insider buys and sells/).uncheck();
  await expect.poll(ids).toEqual([]);
});

test('Server tab: SEC EDGAR user agent is shown, validated by the API and saved', async ({
  page,
}) => {
  const state = {
    cfg: { userAgent: null as string | null, source: 'none', configured: false, locked: false },
    puts: [] as unknown[],
  };
  await page.route('**/api/sec/config', async (route) => {
    if (route.request().method() === 'PUT') {
      const body = route.request().postDataJSON() as { userAgent: string | null };
      state.puts.push(body);
      if (body.userAgent !== null && !body.userAgent.includes('@'))
        return route.fulfill({ status: 422, json: { detail: 'contact email required' } });
      state.cfg = {
        ...state.cfg,
        userAgent: body.userAgent,
        source: body.userAgent ? 'app' : 'none',
        configured: !!body.userAgent,
      };
    }
    return route.fulfill({ json: state.cfg });
  });
  await page.route('**/api/server/status', (route) =>
    route.fulfill({
      json: {
        version: '0.0.0',
        provider: { id: null, name: null, configured: false, cacheSource: 'x' },
        auth: { enabled: false },
      },
    }),
  );
  await page.route('**/api/server/archive', (route) => route.fulfill({ status: 404, json: {} }));
  await page.route('**/api/backups', (route) => route.fulfill({ status: 404, json: {} }));
  await page.goto('/?feed=synthetic');
  await page.waitForFunction(() => window.chart?.store.length > 0);
  await openChartSettings(page);
  const dialog = page.getByRole('dialog', { name: 'Settings' });
  await dialog.getByRole('tab', { name: 'Server' }).click();
  await dialog.getByRole('tab', { name: 'SEC EDGAR' }).click();
  const input = dialog.getByLabel('User-Agent');
  await expect(input).toBeVisible();
  await expect(dialog.getByText(/SEC requires a name and contact email/)).toBeVisible();
  const save = dialog.getByRole('button', { name: 'Save', exact: true });
  await expect(save).toBeDisabled();
  const clear = dialog.getByRole('button', { name: 'Clear', exact: true });

  // Invalid: the server's reason is shown inline.
  await input.fill('no contact here');
  await save.click();
  await expect(dialog.getByTestId('sec-error')).toContainText('contact email required');

  await input.fill('Acme Research ops@acme.example');
  await save.click();
  await expect
    .poll(() => state.puts.at(-1))
    .toEqual({ userAgent: 'Acme Research ops@acme.example' });
  await expect(save).toBeDisabled(); // saved: no longer dirty
  await expect(input).toHaveValue('Acme Research ops@acme.example');
  await expect(clear).toBeEnabled();
  await clear.click();
  await expect(input).toHaveValue('');
  expect(state.puts.at(-1)).toEqual({ userAgent: null });
});

test('Server tab: an env-provided SEC user agent is read-only', async ({ page }) => {
  await page.route('**/api/sec/config', (route) =>
    route.fulfill({
      json: {
        userAgent: 'Env Corp env@corp.example',
        source: 'env',
        configured: true,
        locked: true,
      },
    }),
  );
  await page.route('**/api/server/status', (route) =>
    route.fulfill({
      json: {
        version: '0.0.0',
        provider: { id: null, name: null, configured: false, cacheSource: 'x' },
        auth: { enabled: false },
      },
    }),
  );
  await page.route('**/api/server/archive', (route) => route.fulfill({ status: 404, json: {} }));
  await page.route('**/api/backups', (route) => route.fulfill({ status: 404, json: {} }));
  await page.goto('/?feed=synthetic');
  await page.waitForFunction(() => window.chart?.store.length > 0);
  await openChartSettings(page);
  const dialog = page.getByRole('dialog', { name: 'Settings' });
  await dialog.getByRole('tab', { name: 'Server' }).click();
  await dialog.getByRole('tab', { name: 'SEC EDGAR' }).click();
  await expect(dialog.getByLabel('User-Agent')).toHaveValue('Env Corp env@corp.example');
  await expect(dialog.getByLabel('User-Agent')).toHaveAttribute('readonly', '');
  await expect(dialog.getByTestId('sec-env-note')).toBeVisible();
});
