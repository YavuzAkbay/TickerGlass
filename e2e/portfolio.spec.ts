import type { Page, Route } from '@playwright/test';
import { expect, test } from './fixtures';
import { mockMarket, mockSnapshots, quote } from './market';

type Json = Record<string, unknown>;

const PORTFOLIO = {
  id: 'p1',
  name: 'Long-term',
  baseCurrency: 'USD',
  benchmark: 'SPY',
  costMethod: 'fifo',
  revision: 1,
  createdAt: '2025-01-01T00:00:00Z',
  updatedAt: '2025-01-01T00:00:00Z',
};

let seq = 0;
function tx(patch: Json): Json {
  seq++;
  return {
    id: `t${seq}`,
    portfolioId: 'p1',
    kind: 'buy',
    time: '2025-01-02T15:00:00Z',
    symbol: 'AAPL',
    quantity: 1,
    price: 1,
    amount: null,
    fee: 0,
    currency: 'USD',
    note: null,
    source: 'manual',
    externalId: null,
    importBatch: null,
    seq,
    revision: 1,
    createdAt: '2025-01-01T00:00:00Z',
    updatedAt: '2025-01-01T00:00:00Z',
    ...patch,
  };
}

/** In-memory portfolio API: one portfolio, its transactions and an empty journal. */
async function mockPortfolio(page: Page, rows: Json[]): Promise<Json[]> {
  const fulfill = (route: Route, json: unknown, status = 200) => route.fulfill({ status, json });
  await page.route(/\/api\/(portfolios|transactions)(\/|$|\?)/, async (route) => {
    const req = route.request();
    const path = new URL(req.url()).pathname.replace(/^\/api/, '');
    const m = req.method();
    if (path === '/portfolios' && m === 'GET') return fulfill(route, [PORTFOLIO]);
    if (path === '/portfolios/p1/journal' && m === 'GET') return fulfill(route, []);
    if (path === '/portfolios/p1/transactions' && m === 'GET') return fulfill(route, rows);
    if (path === '/portfolios/p1/transactions' && m === 'POST') {
      const row = tx(JSON.parse(req.postData() ?? '{}') as Json);
      rows.push(row);
      return fulfill(route, row, 201);
    }
    const del = /^\/transactions\/([^/]+)$/.exec(path);
    if (del && m === 'DELETE') {
      const i = rows.findIndex((r) => r.id === del[1]);
      if (i >= 0) rows.splice(i, 1);
      return route.fulfill({ status: 204 });
    }
    return fulfill(route, { detail: `unhandled ${m} ${path}` }, 501);
  });
  return rows;
}

async function openPanel(page: Page) {
  await page.goto('/?feed=synthetic');
  await page.waitForFunction(
    () => (window as unknown as { chart?: { store: { length: number } } }).chart?.store.length,
  );
  await page.getByRole('tab', { name: 'Portfolio' }).click();
  await expect(page.locator('.pf-panel')).toBeVisible();
}

test.beforeEach(async ({ page }) => {
  seq = 0;
  await mockMarket(page, {
    quotes: {
      AAPL: quote('AAPL', 200, 196),
      MSFT: quote('MSFT', 420, 425),
      NVDA: quote('NVDA', 150, 148),
    },
  });
});

test('holdings show positions with actions; quick line adds and undoes a trade', async ({
  page,
}) => {
  const rows = await mockPortfolio(page, [
    tx({
      kind: 'cashIn',
      symbol: null,
      amount: 20000,
      quantity: null,
      price: null,
      time: '2025-01-01T10:00:00Z',
    }),
    tx({ symbol: 'AAPL', quantity: 40, price: 150 }),
    tx({ symbol: 'MSFT', quantity: 10, price: 380, time: '2025-02-02T15:00:00Z' }),
    tx({ symbol: 'NVDA', quantity: 20, price: 100, time: '2025-03-02T15:00:00Z' }),
    tx({ symbol: 'NVDA', kind: 'sell', quantity: 20, price: 140, time: '2025-06-02T15:00:00Z' }),
  ]);
  await openPanel(page);

  const positions = page.getByRole('list', { name: 'Positions' });
  await expect(positions.locator('.pf-pos')).toHaveCount(2);
  await expect(positions.locator('.pf-pos-sym').first()).toContainText('AAPL');
  await page.screenshot({ path: '/tmp/pf-holdings.png' });

  // Row action: Sell prefills symbol, currency and the last price.
  await positions.locator('.pf-pos').first().hover();
  await page.getByRole('button', { name: 'Sell AAPL' }).click();
  const dlg = page.getByRole('dialog', { name: 'Add transaction' });
  await expect(dlg).toBeVisible();
  await expect(dlg.getByRole('radio', { name: 'Sell' })).toHaveAttribute('aria-checked', 'true');
  await expect(dlg.getByRole('button', { name: /^Max 40/ })).toBeVisible();
  await dlg.getByRole('button', { name: /^Max 40/ }).click();
  await expect(dlg.locator('.pf-total-line')).toContainText('Proceeds');
  await page.screenshot({ path: '/tmp/pf-form.png' });
  await dlg.getByRole('button', { name: 'Cancel' }).click();
  await expect(dlg).toBeHidden();

  // Quick-trade line.
  const quick = page.getByRole('combobox', { name: 'Quick trade' });
  await quick.fill('buy 5 msft 400 fee 1');
  await expect(page.locator('.pf-quick-sum')).toContainText('Buy 5 MSFT');
  await page.screenshot({ path: '/tmp/pf-quick.png' });
  await quick.press('Enter');
  await expect(quick).toHaveValue('');
  await expect.poll(() => rows.length).toBe(6);
  await page.locator('.io-toast-action', { hasText: 'Undo' }).click();
  await expect.poll(() => rows.length).toBe(5);

  // Closed positions, sort by name.
  await page.getByRole('button', { name: /Closed positions/ }).click();
  await expect(page.getByRole('list', { name: 'Closed positions' })).toContainText('NVDA');
  await page.getByRole('radio', { name: 'A–Z' }).click();
  await expect(positions.locator('.pf-pos-sym').first()).toContainText('AAPL');

  // Activity: month groups and the type chips.
  await page.getByRole('tab', { name: 'Activity' }).click();
  await expect(page.locator('.pf-month').first()).toBeVisible();
  await page.getByRole('button', { name: 'Sells', exact: true }).click();
  await expect(page.locator('.pf-rows li')).toHaveCount(1);
  await page.screenshot({ path: '/tmp/pf-activity.png' });

  // Privacy hides amounts, keeps percentages.
  await page.getByRole('button', { name: 'Hide amounts' }).click();
  await expect(page.locator('.pf-panel.private')).toBeVisible();
  await page.getByRole('tab', { name: 'Holdings' }).click();
  await page.screenshot({ path: '/tmp/pf-private.png' });
});

test('the chart shows the holding on the symbol card', async ({ page }) => {
  await mockPortfolio(page, [tx({ symbol: 'AAPL', quantity: 40, price: 150 })]);
  await page.goto('/?feed=synthetic');
  await page.waitForFunction(
    () => (window as unknown as { chart?: { store: { length: number } } }).chart?.store.length,
  );
  await page.evaluate(() =>
    (
      window as unknown as { chart: { setSymbolAndInterval: (s: string, i: string) => void } }
    ).chart.setSymbolAndInterval('AAPL', '1D'),
  );
  await expect(page.locator('.sc-hold')).toContainText('40 sh');
  await page.screenshot({ path: '/tmp/pf-chart.png' });
});

test('ticker fields suggest symbols and flag unknown tickers; currency is a picker', async ({
  page,
}) => {
  await mockPortfolio(page, []);
  await page.route(/\/api\/symbols\/[^/?]+$/, (route) => {
    const sym = decodeURIComponent(new URL(route.request().url()).pathname.split('/').pop()!);
    if (sym === 'search') return route.fallback();
    if (sym.toUpperCase() === 'ABCXYZ')
      return route.fulfill({ status: 404, json: { detail: 'Unknown symbol' } });
    return route.fallback();
  });
  await openPanel(page);
  await page.getByRole('button', { name: /^Add/ }).first().click();
  const dlg = page.getByRole('dialog', { name: 'Add transaction' });

  // Suggestions while typing (the synthetic feed echoes the query), chart-style rows; picking
  // fills the ticker and the line under it confirms it.
  const sym = dlg.getByRole('combobox', { name: 'Symbol' });
  await sym.fill('aapl');
  const list = dlg.getByRole('listbox');
  await expect(list.getByRole('option')).toHaveCount(1);
  await expect(list.locator('.dlg-symrow')).toContainText('Synthetic');
  await page.screenshot({ path: '/tmp/pf-suggest.png' });
  await list.getByRole('option').first().click();
  await expect(list).toBeHidden();
  await expect(sym).toHaveValue('AAPL');
  await expect(dlg.locator('.pf-ticker-ok')).toContainText('Apple Inc.');
  await page.screenshot({ path: '/tmp/pf-ticker.png' });

  // Unknown ticker: said so, and the form does not save.
  await sym.fill('ABCXYZ');
  await sym.press('Escape');
  await expect(dlg.getByText('No ticker “ABCXYZ” found')).toBeVisible();
  await dlg.getByRole('textbox', { name: 'Shares' }).fill('1');
  await dlg.getByRole('textbox', { name: 'Price per share' }).fill('10');
  await dlg.getByRole('button', { name: 'Add', exact: true }).click();
  await expect(dlg).toBeVisible();

  // Currency is a closed list.
  const ccy = dlg.getByRole('combobox', { name: 'Currency' });
  await expect(ccy).toHaveJSProperty('tagName', 'SELECT');
  await ccy.selectOption('EUR');
  await expect(ccy).toHaveValue('EUR');
  await dlg.getByRole('button', { name: 'Cancel' }).click();

  // Quick line: unknown ticker is flagged and Enter does not save.
  const quick = page.getByRole('combobox', { name: 'Quick trade' });
  await quick.fill('buy 1 abcxyz 10');
  await expect(page.locator('.pf-quick-bad')).toContainText('ABCXYZ');
  await page.screenshot({ path: '/tmp/pf-quick-bad.png' });
  await quick.fill('');

  // Portfolio settings: base currency picker, benchmark ticker search.
  await page.getByRole('button', { name: /^Portfolio: / }).click();
  await page.getByRole('menuitem', { name: 'Portfolio settings' }).click();
  const settings = page.getByRole('dialog', { name: 'Portfolio settings' });
  await expect(settings.getByRole('combobox', { name: 'Base currency' })).toHaveValue('USD');
  const bench = settings.getByRole('combobox', { name: 'Benchmark (optional)' });
  await bench.fill('ABCXYZ');
  await expect(settings.getByText('No ticker “ABCXYZ” found')).toBeVisible();
  await expect(settings.getByRole('button', { name: 'Save' })).toBeDisabled();
  await page.screenshot({ path: '/tmp/pf-settings.png' });
});

test('allocation tab: warnings, grouping and the cash toggle', async ({ page }) => {
  await mockPortfolio(page, [
    tx({
      kind: 'cashIn',
      symbol: null,
      amount: 20000,
      quantity: null,
      price: null,
      time: '2025-01-01T10:00:00Z',
    }),
    tx({ symbol: 'AAPL', quantity: 40, price: 150 }),
    tx({ symbol: 'MSFT', quantity: 10, price: 380, time: '2025-02-02T15:00:00Z' }),
  ]);
  // Without this the sandbox guard rejects the snapshot request.
  await mockSnapshots(page, {
    rows: {
      AAPL: { sector: 'Technology' },
      MSFT: { sector: 'Technology' },
    },
  });
  await openPanel(page);
  await page.getByRole('tab', { name: 'Allocation' }).click();

  // AAPL 8,000, MSFT 4,200 and cash 10,200: over the 20 % holding and 40 % sector limits.
  const legend = page.getByRole('list', { name: 'Holding' });
  await expect(legend.locator('.pf-alloc-item')).toHaveCount(3);
  const warn = page.getByRole('status', { name: 'Concentration warnings' });
  await expect(warn).toContainText('AAPL is');
  await expect(warn).toContainText('Technology sector');

  // The cash toggle drops the Cash slice but not the warnings.
  await page.getByRole('checkbox', { name: 'Include cash' }).uncheck();
  await expect(legend.locator('.pf-alloc-item')).toHaveCount(2);
  await expect(legend).not.toContainText('Cash');
  await expect(warn).toContainText('AAPL is');

  // Grouping by sector merges both holdings into one slice.
  await page.getByRole('combobox', { name: 'Group by' }).selectOption('sector');
  const bySector = page.getByRole('list', { name: 'Sector' });
  await expect(bySector.locator('.pf-alloc-item')).toHaveCount(1);
  await expect(bySector).toContainText('Technology');
  await expect(bySector).toContainText('100.0%');

  await page.setViewportSize({ width: 1400, height: 1000 });
  await page.getByRole('combobox', { name: 'Group by' }).selectOption('holding');
  await page.getByRole('checkbox', { name: 'Include cash' }).check();
  await page.locator('.pf-panel').screenshot({ path: '/tmp/alloc-after.png' });
});

test('performance tab: risk stats and the correlation matrix', async ({ page }) => {
  await mockPortfolio(page, [
    tx({ symbol: 'AAPL', quantity: 40, price: 150 }),
    tx({ symbol: 'MSFT', quantity: 10, price: 380, time: '2025-02-02T15:00:00Z' }),
  ]);
  await openPanel(page);
  await page.setViewportSize({ width: 1400, height: 1000 });
  await page.getByRole('tab', { name: 'Performance' }).click();

  // Risk figures are computed from the synthetic daily bars.
  await expect(page.getByText('Volatility (annualised)')).toBeVisible();
  await expect(page.getByText('Sharpe ratio')).toBeVisible();
  await expect(page.getByText('Beta vs SPY')).toBeVisible();
  await expect(page.getByRole('spinbutton', { name: 'Risk-free rate' })).toHaveValue('0');

  // Closed by default; opening loads the matrix of both holdings.
  const toggle = page.getByRole('button', { name: 'Correlation of holdings' });
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-expanded', 'true');
  const matrix = page.getByRole('table', { name: 'Correlation matrix of daily returns' });
  await expect(matrix).toBeVisible();
  await expect(matrix.locator('tbody tr')).toHaveCount(2);
  await expect(matrix.locator('td[title^="AAPL / MSFT"]')).toHaveCount(1);
  await expect(matrix.locator('td.pf-corr-self')).toHaveCount(2);
  const lookback = page.getByRole('group', { name: 'Lookback' });
  await lookback.getByRole('button', { name: '3M' }).click();
  await expect(lookback.getByRole('button', { name: '3M' })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await page.locator('.pf-panel').screenshot({ path: '/tmp/risk-after.png' });
});

test('correlation matrix with ten holdings fits the panel', async ({ page }) => {
  const syms = ['AAPL', 'MSFT', 'NVDA', 'GOOG', 'AMZN', 'META', 'TSLA', 'NFLX', 'AMD', 'INTC'];
  await mockMarket(page, {
    quotes: Object.fromEntries(syms.map((s, i) => [s, quote(s, 100 + i * 20, 99 + i * 20)])),
  });
  await mockPortfolio(
    page,
    syms.map((s, i) =>
      tx({ symbol: s, quantity: 10 + i, price: 90 + i * 20, time: '2025-02-03T15:00:00Z' }),
    ),
  );
  // `synthetic-multi` gives every symbol its own random walk, so the cells differ.
  await page.goto('/?feed=synthetic-multi');
  await page.waitForFunction(
    () => (window as unknown as { chart?: { store: { length: number } } }).chart?.store.length,
  );
  await page.getByRole('tab', { name: 'Portfolio' }).click();
  await expect(page.locator('.pf-panel')).toBeVisible();
  await page.setViewportSize({ width: 1400, height: 1400 });
  await page.getByRole('tab', { name: 'Performance' }).click();
  await page.getByRole('button', { name: 'Correlation of holdings' }).click();
  const matrix = page.getByRole('table', { name: 'Correlation matrix of daily returns' });
  await expect(matrix.locator('tbody tr')).toHaveCount(10);
  await expect(matrix.locator('td.pf-corr-self')).toHaveCount(10);
  // Not all identical: some pair differs from +1.00.
  await expect(matrix.locator('td[title$=": 1.00"]:not(.pf-corr-self)')).not.toHaveCount(90);
  // The matrix fits inside the panel (no horizontal overflow).
  const fits = await matrix.evaluate((el) => {
    const panel = el.closest('.pf-panel')!;
    return el.getBoundingClientRect().right <= panel.getBoundingClientRect().right;
  });
  expect(fits).toBe(true);
  await matrix.scrollIntoViewIfNeeded();
  await page.locator('.pf-panel').screenshot({ path: '/tmp/risk-10x10.png' });
});
