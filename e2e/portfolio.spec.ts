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
  targets: null,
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
async function mockPortfolio(page: Page, rows: Json[], saves: Json[] = []): Promise<Json[]> {
  const current: Json = { ...PORTFOLIO };
  const fulfill = (route: Route, json: unknown, status = 200) => route.fulfill({ status, json });
  await page.route(/\/api\/(portfolios|transactions)(\/|$|\?)/, async (route) => {
    const req = route.request();
    const path = new URL(req.url()).pathname.replace(/^\/api/, '');
    const m = req.method();
    if (path === '/portfolios' && m === 'GET') return fulfill(route, [current]);
    if (path === '/portfolios/p1' && m === 'PUT') {
      const body = JSON.parse(req.postData() ?? '{}') as Json;
      saves.push(body);
      if ('targets' in body) current.targets = body.targets;
      current.name = body.name;
      current.revision = (current.revision as number) + 1;
      return fulfill(route, current);
    }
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
  // The panel reads sectors and names; the sandbox guard rejects an unmocked snapshot request.
  await mockSnapshots(page);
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
  await page.getByTestId('pf-sort').click();
  await page.getByTestId('pf-sort-name').click();
  await page.keyboard.press('Escape');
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
  await page.getByRole('tab', { name: 'Analysis' }).click();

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

test('income tab shows received dividends and the forecast', async ({ page }) => {
  const DAY = 86_400_000;
  const ago = (days: number) => new Date(Date.now() - days * DAY).toISOString();
  const sec = (days: number) => Math.floor((Date.now() - days * DAY) / 1000);
  // Re-mock with dividend history: AAPL paid 0.50 quarterly, MSFT never.
  await mockMarket(page, {
    quotes: { AAPL: quote('AAPL', 200, 196), MSFT: quote('MSFT', 420, 425) },
    events: {
      AAPL: {
        dividends: [
          { t: sec(318), amount: 0.5 },
          { t: sec(227), amount: 0.5 },
          { t: sec(136), amount: 0.5 },
          { t: sec(45), amount: 0.5 },
        ],
        splits: [],
        earnings: [],
      },
      MSFT: { dividends: [], splits: [], earnings: [] },
    },
  });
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
    // Six quarterly payments (18 months): the last four fall inside the trailing 12 months.
    ...[0, 1, 2, 3, 4, 5].map((k) =>
      tx({
        kind: 'dividend',
        symbol: 'AAPL',
        amount: 20,
        fee: 3,
        quantity: null,
        price: null,
        time: ago(30 + 91 * k),
      }),
    ),
  ]);
  await openPanel(page);
  await page.setViewportSize({ width: 1400, height: 1000 });
  await page.getByRole('tab', { name: 'Income' }).click();

  const panel = page.locator('.pf-panel');
  const stat = (label: string) => panel.locator('.pf-stat', { hasText: label });
  // Four payments in the window, each 20 gross with 3 withheld; six in all.
  // Forecast: 4 ex-dates x 0.50 x 40 shares = 80 gross.
  await expect(stat('Last 12 months')).toContainText('$80.00');
  await expect(stat('All time')).toContainText('$120.00');
  await expect(stat('Withholding tax')).toContainText('$18.00');
  await expect(stat('Next 12 months').first()).toContainText('$80.00');
  const row = panel.locator('.pf-inc-table tbody tr', { hasText: 'AAPL' });
  await expect(row).toContainText('1.33%');
  await expect(panel.getByTestId('income-nodata')).toContainText('MSFT');
  await expect(panel.getByRole('img', { name: /Dividend income bars/ })).toBeVisible();

  // Year view and the persisted choice.
  await panel.getByRole('button', { name: 'Year' }).click();
  await expect(panel.getByRole('button', { name: 'Year' })).toHaveAttribute('aria-pressed', 'true');
  await panel.getByRole('button', { name: 'Month' }).click();
  await panel.screenshot({ path: '/tmp/income-after2.png' });

  // Hide amounts: the chart's name carries none.
  await page.getByRole('button', { name: 'Hide amounts' }).click();
  await expect(
    panel.getByRole('img', { name: 'Dividend income bars. Amounts hidden.' }),
  ).toBeVisible();
});

test('analysis tab: gains section reports realized gains per tax year and exports CSV', async ({
  page,
}) => {
  await mockPortfolio(page, [
    tx({
      kind: 'cashIn',
      symbol: null,
      amount: 50000,
      quantity: null,
      price: null,
      time: '2023-01-01T10:00:00Z',
    }),
    tx({ symbol: 'AAPL', quantity: 10, price: 100, time: '2023-02-10T12:00:00Z' }),
    tx({ symbol: 'MSFT', quantity: 10, price: 50, time: '2024-02-10T12:00:00Z' }),
    // 2024: MSFT short term -100, AAPL 4 sh long term +120. 2025: AAPL 6 sh long term -60.
    tx({ kind: 'sell', symbol: 'MSFT', quantity: 10, price: 40, time: '2024-03-15T12:00:00Z' }),
    tx({ kind: 'sell', symbol: 'AAPL', quantity: 4, price: 130, time: '2024-05-20T12:00:00Z' }),
    tx({ kind: 'sell', symbol: 'AAPL', quantity: 6, price: 90, time: '2025-01-20T12:00:00Z' }),
  ]);
  await mockSnapshots(page, {
    rows: { AAPL: { sector: 'Technology' }, MSFT: { sector: 'Technology' } },
  });
  await openPanel(page);
  await page.setViewportSize({ width: 1400, height: 1000 });
  await page.getByRole('tab', { name: 'Analysis' }).click();
  await page.getByRole('button', { name: 'Gains' }).click();

  const panel = page.locator('.pf-panel');
  const totals = panel.getByTestId('gains-totals');
  const stat = (label: string) => totals.locator('.pf-stat', { hasText: label });

  // The latest year with sales (2025) opens first: 6 sh sold at 90 against a cost of 600.
  await expect(panel.getByRole('combobox', { name: 'Tax year', exact: true })).toHaveValue('2025');
  await expect(stat('Proceeds')).toContainText('$540.00');
  await expect(stat('Cost')).toContainText('$600.00');
  await expect(stat('Realized gain')).toContainText('\u2212$60.00');
  await expect(stat('Long term')).toContainText('\u2212$60.00');

  await panel.getByRole('combobox', { name: 'Tax year', exact: true }).selectOption('2024');
  await expect(stat('Proceeds')).toContainText('$920.00');
  await expect(stat('Cost')).toContainText('$900.00');
  await expect(stat('Realized gain')).toContainText('+$20.00');
  await expect(stat('Short term')).toContainText('\u2212$100.00');
  await expect(stat('Long term')).toContainText('+$120.00');
  await expect(panel.locator('.pf-inc-table tbody tr', { hasText: 'MSFT' })).toContainText(
    '\u2212$100.00',
  );

  await panel.getByRole('button', { name: /Lots \(2\)/ }).click();
  await expect(panel.getByTestId('gains-lots').locator('tbody tr')).toHaveCount(2);
  await expect(panel.getByText('Informational only, not tax advice.')).toBeVisible();
  await expect(stat('Sales')).toContainText('2');
  await panel.screenshot({ path: '/tmp/gains-after2.png' });

  const [download] = await Promise.all([
    page.waitForEvent('download'),
    panel.getByRole('button', { name: 'Export CSV' }).click(),
  ]);
  expect(download.suggestedFilename()).toBe('tickerglass-gains-Long-term-2024.csv');
  const stream = await download.createReadStream();
  let csv = '';
  for await (const chunk of stream) csv += String(chunk);
  const rows = csv.replace(/^\uFEFF/, '').split('\n');
  expect(rows[0]).toBe(
    'symbol,currency,acquired,sold,quantity_split_adjusted,proceeds,cost,gain,holding_days,term,proceeds_base,cost_base,gain_base,fx_flag',
  );
  expect(rows).toHaveLength(3);
  expect(
    rows.some((r) => r.startsWith('MSFT,USD,2024-02-10,2024-03-15,10,400,500,-100,34,short')),
  ).toBe(true);

  // Without the term split the short / long split is gone.
  await panel.getByRole('button', { name: 'None' }).click();
  await expect(stat('Short term')).toHaveCount(0);
  await panel.getByRole('button', { name: '1 year' }).click();
});

test('a stored allocation tab opens Analysis', async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem(
      'tickerglass-portfolio',
      JSON.stringify({ state: { tab: 'allocation' }, version: 1 }),
    );
  });
  await mockPortfolio(page, [tx({ symbol: 'AAPL', quantity: 40, price: 150 })]);
  // The Allocation section (the default) asks for sectors.
  await mockSnapshots(page, { rows: { AAPL: { sector: 'Technology' } } });
  await openPanel(page);
  await expect(page.getByRole('tab', { name: 'Analysis' })).toHaveAttribute(
    'aria-selected',
    'true',
  );
});

test('performance risk stats, and the correlation matrix under Analysis', async ({ page }) => {
  await mockPortfolio(page, [
    tx({ symbol: 'AAPL', quantity: 40, price: 150 }),
    tx({ symbol: 'MSFT', quantity: 10, price: 380, time: '2025-02-02T15:00:00Z' }),
  ]);
  await openPanel(page);
  await page.setViewportSize({ width: 1400, height: 1000 });
  await page.getByRole('tab', { name: 'Performance' }).click();

  // Risk figures are computed from the synthetic daily bars.
  await expect(page.getByTestId('pf-perf-head')).toContainText('Your return');
  await expect(page.getByText(/^Volatility/)).toBeVisible();
  // The totals belong to Holdings only.
  await expect(page.getByTestId('pf-head')).toHaveCount(0);
  await expect(page.getByText('Sharpe ratio')).toBeVisible();
  await expect(page.getByText('Beta vs SPY')).toBeVisible();
  await expect(page.getByRole('spinbutton', { name: 'Risk-free rate' })).toHaveValue('0');

  // The matrix of both holdings loads when its Analysis section opens.
  await page.getByRole('tab', { name: 'Analysis' }).click();
  await page.getByRole('button', { name: 'Correlation of holdings' }).click();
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
  await page.getByRole('tab', { name: 'Analysis' }).click();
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

test('rebalance: set targets, see the trade list, draft a trade into the composer', async ({
  page,
}) => {
  const saves: Json[] = [];
  await mockPortfolio(
    page,
    [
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
    ],
    saves,
  );
  await mockSnapshots(page, {
    rows: { AAPL: { sector: 'Technology' }, MSFT: { sector: 'Technology' } },
  });
  await openPanel(page);
  await page.getByRole('tab', { name: 'Analysis' }).click();
  await page.getByRole('button', { name: 'Rebalance' }).click();

  const panel = page.locator('.pf-panel');
  // No targets, no plan: just a hint. Discard puts the editor back to that.
  await expect(panel.getByTestId('rebalance-notargets')).toBeVisible();
  await expect(panel.locator('.pf-rb-table')).toHaveCount(0);
  await panel.getByRole('button', { name: 'Use current weights' }).click();
  await expect(panel.getByTestId('rebalance-unsaved')).toBeVisible();
  await panel.getByRole('button', { name: 'Discard' }).click();
  await expect(panel.getByTestId('rebalance-unsaved')).toBeHidden();
  await expect(panel.getByTestId('rebalance-notargets')).toBeVisible();

  // Positions 8000 + 4200, cash 10200: total 22400. Start from the current weights.
  await panel.getByRole('button', { name: 'Use current weights' }).click();
  await expect(panel.getByRole('spinbutton', { name: 'Target weight of AAPL' })).toHaveValue(
    '35.7',
  );
  await panel.getByRole('spinbutton', { name: 'Target weight of AAPL' }).fill('50');

  // A holding without a target is sold in a full rebalance: said above the table.
  await panel.getByRole('button', { name: 'Remove MSFT' }).click();
  await expect(panel.getByTestId('rebalance-untargeted')).toContainText('will be sold: MSFT');
  await panel.getByRole('combobox', { name: 'Add a symbol' }).fill('msft');
  await panel.getByRole('combobox', { name: 'Add a symbol' }).press('Enter');
  await panel.getByRole('spinbutton', { name: 'Target weight of MSFT' }).fill('30');
  await expect(panel.getByTestId('rebalance-untargeted')).toBeHidden();

  // The draft survives switching sections.
  await page.getByRole('button', { name: 'Gains' }).click();
  await page.getByRole('button', { name: 'Rebalance' }).click();
  await expect(panel.getByRole('spinbutton', { name: 'Target weight of AAPL' })).toHaveValue('50');
  await expect(panel.getByTestId('rebalance-unsaved')).toBeVisible();
  await expect(panel.getByTestId('rebalance-sum')).toContainText('Targets 80% · cash 20%');
  await expect(panel.getByTestId('rebalance-unsaved')).toBeVisible();

  // Over 100 blocks Save.
  await panel.getByRole('spinbutton', { name: 'Target weight of MSFT' }).fill('60');
  await expect(panel.getByTestId('rebalance-sum')).toContainText('at most 100%');
  await expect(panel.getByRole('button', { name: 'Save targets' })).toBeDisabled();
  await panel.getByRole('spinbutton', { name: 'Target weight of MSFT' }).fill('30');

  await panel.getByRole('button', { name: 'Save targets' }).click();
  await expect(panel.getByTestId('rebalance-unsaved')).toBeHidden();
  expect(saves).toHaveLength(1);
  expect(saves[0]?.targets).toEqual({
    level: 'holding',
    weights: { AAPL: 50, MSFT: 30 },
    bandPct: 0,
  });

  // AAPL 8000 -> 11200: buy 16 shares at 200. MSFT 4200 -> 6720: buy 6 at 420.
  const trades = panel.locator('.pf-rb-trade');
  await expect(trades.filter({ hasText: 'AAPL' })).toContainText('Buy 16 AAPL');
  await expect(trades.filter({ hasText: 'MSFT' })).toContainText('Buy 6 MSFT');
  await expect(page.getByText('Targets saved')).toBeHidden({ timeout: 10_000 });
  await panel.screenshot({ path: '/tmp/rebalance-after2.png' });

  // New cash only keeps the buys, never sells.
  await panel.getByRole('button', { name: 'New cash only' }).click();
  await expect(panel.getByTestId('rebalance-summary')).toContainText('To invest');
  await panel.getByRole('button', { name: 'Full rebalance' }).click();

  // Draft opens the composer prefilled; nothing is saved.
  await panel.getByRole('button', { name: 'Draft Buy AAPL' }).click();
  const dlg = page.getByRole('dialog', { name: 'Add transaction' });
  await expect(dlg.getByRole('combobox', { name: 'Symbol' })).toHaveValue('AAPL');
  await expect(dlg.getByRole('textbox', { name: 'Shares' })).toHaveValue('16');
  await expect(dlg.getByRole('textbox', { name: 'Price per share' })).toHaveValue('200');
  await dlg.getByRole('button', { name: 'Cancel' }).click();
});

test('the top block, value curve and tabs fit the docked panel', async ({ page }) => {
  await mockPortfolio(page, [tx({ symbol: 'AAPL', quantity: 40, price: 150 })]);
  await openPanel(page);
  const head = page.getByTestId('pf-head');
  await expect(head).toContainText('$8,000.00');
  await expect(head).toContainText('Total return');
  await expect(page.getByTestId('pf-curve').getByRole('img')).toBeVisible();
  const cut = await page
    .getByRole('tab', { name: /Holdings|Income|Activity|Performance|Analysis|Journal/ })
    .evaluateAll((tabs) => tabs.filter((el) => el.scrollWidth > el.clientWidth).length);
  expect(cut).toBe(0);
  const list = page.getByRole('tablist', { name: 'Portfolio view' });
  expect(await list.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0);
  const last = (await page.getByRole('tab', { name: 'Journal' }).boundingBox())!;
  const panel = (await page.locator('.pf-panel').boundingBox())!;
  expect(last.x + last.width).toBeLessThanOrEqual(panel.x + panel.width);
  await expect(page.getByTestId('pf-movers')).toContainText('+$160.00');
  await expect(page.getByTestId('pf-sectors')).toContainText('Technology');

  // Hidden amounts: none left in the movers' accessible name.
  await page.getByRole('button', { name: 'Hide amounts' }).click();
  await expect(page.getByRole('button', { name: 'AAPL, open on chart' })).toBeVisible();
});

test('the workspace table weighs holdings against targets and drafts the trade', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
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
    tx({ symbol: 'MSFT', quantity: 10, price: 380 }),
  ]);
  await openPanel(page);
  await page.getByTestId('section-size').click();

  const table = page.getByRole('table', { name: 'Positions' });
  await expect(table.getByRole('columnheader', { name: 'Shares' })).toBeVisible();
  await expect(table.locator('tbody tr', { hasText: 'AAPL' })).toContainText('65.6%');

  // Without targets the control leads to Rebalance.
  await page.getByRole('button', { name: 'Set targets' }).click();
  await page.getByRole('button', { name: 'Use current weights' }).click();
  await page.getByRole('spinbutton', { name: 'Target weight of AAPL' }).fill('50');
  await page.getByRole('spinbutton', { name: 'Target weight of MSFT' }).fill('50');
  await page.getByRole('button', { name: 'Save targets' }).click();
  await page.getByRole('tab', { name: 'Holdings' }).click();

  await expect(
    table.getByRole('img', { name: '35.7% of the portfolio, target 50.0%' }),
  ).toBeVisible();
  await page.getByRole('button', { name: 'Show trades to target' }).click();
  await table.getByRole('button', { name: 'Buy 16 AAPL' }).click();
  const dlg = page.getByRole('dialog', { name: 'Add transaction' });
  await expect(dlg.getByRole('textbox', { name: 'Shares' })).toHaveValue('16');
});

test('a journal note shows under its trade', async ({ page }) => {
  const rows = [tx({ symbol: 'AAPL', quantity: 40, price: 150 })];
  await mockPortfolio(page, rows);
  await page.route(/\/api\/portfolios\/p1\/journal$/, (route) =>
    route.fulfill({
      json: [
        {
          id: 'j1',
          portfolioId: 'p1',
          transactionId: 't1',
          symbol: 'AAPL',
          noteId: 'n1',
          setup: 'Pullback',
          tags: [],
          stop: null,
          rMultiple: null,
          hasScreenshot: false,
          status: null,
          side: null,
          entry: null,
          target: null,
          quantity: null,
          revision: 1,
          createdAt: '2025-01-02T15:00:00Z',
          updatedAt: '2025-01-02T15:00:00Z',
        },
      ],
    }),
  );
  await page.route(/\/api\/notes\/n1$/, (route) =>
    route.fulfill({
      json: { id: 'n1', text: 'Bought the 50-day average.', symbol: 'AAPL', revision: 1 },
    }),
  );
  await openPanel(page);
  await page.getByRole('tab', { name: 'Activity' }).click();
  const note = page.getByRole('button', { name: 'Open journal note for AAPL' });
  await expect(note).toContainText('Bought the 50-day average.');
  await note.click();
  await expect(page.getByRole('tab', { name: 'Journal' })).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByRole('textbox', { name: 'Initial stop' })).toBeVisible();
});
