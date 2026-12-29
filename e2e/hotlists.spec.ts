import type { Page } from '@playwright/test';
import { expect, test } from './fixtures';
import {
  hotlistRow,
  mockBreadth,
  mockHotlists,
  mockSnapshots,
  mockMarket,
  quote,
  type HotlistsMockOptions,
} from './market';

declare global {
  interface Window {
    chart: import('@tickerglass/engine').Chart;
  }
}

const QUOTES = {
  NVDA: quote('NVDA', 110, 100),
  MSFT: quote('MSFT', 400, 400),
  AAPL: quote('AAPL', 190, 200),
};

const ROWS: HotlistsMockOptions['rows'] = {
  gainers: [hotlistRow('NVDA', 3, 101, 3), hotlistRow('MSFT', 1.5, 403, 1.5)],
  unusualVolume: [hotlistRow('AAPL', 3.2, 198, -1), hotlistRow('MSFT', 2.4, 403, 1.5)],
  oversold: [hotlistRow('AAPL', 27, 198, -1)],
};

async function boot(page: Page, hot: HotlistsMockOptions = { rows: ROWS }) {
  await mockMarket(page, { quotes: QUOTES, screener: { mode: 'server' } });
  const hotlists = await mockHotlists(page, hot);
  await mockSnapshots(page);
  await mockBreadth(page);
  await page.goto('/?feed=synthetic');
  await page.waitForFunction(() => window.chart?.getState() != null);
  return hotlists;
}

/** Hotlists live in the Movers block of the Market screen. */
const openMovers = async (page: Page) => {
  await page.getByTestId('nav-open-overview').click();
  await expect(page.getByTestId('ov-movers')).toBeVisible();
};
const movers = (page: Page) => page.getByTestId('ov-movers').locator('.hl-row');
const chartSymbol = (page: Page) => page.evaluate(() => window.chart.getSymbol());

test('ranks the page universe and overlays live prices', async ({ page }) => {
  const hotlists = await boot(page);
  await openMovers(page);

  await expect(page.getByTestId('hl-asof')).toContainText('Changes are up to the 2026-11-05 close');
  await expect(page.getByTestId('hl-asof')).toContainText('Prices are live');
  await expect(page.getByTestId('hl-kind')).toHaveValue('leaders');
  await expect(page.getByTestId('hl-universe')).toHaveValue('');
  await expect(movers(page)).toHaveCount(2);
  // The live quote (110 vs 100) replaces the snapshot's last (101); the change stays
  // the one the ranking used (3%).
  await expect(page.getByTestId('hl-last-NVDA')).toHaveText('110.00');
  await expect(page.getByTestId('hl-chg-NVDA')).toHaveText('+3.00%');
  expect(hotlists.requests).toContainEqual({
    kind: 'gainers',
    universe: 'list:sp500',
    limit: '25',
  });
  await page.getByTestId('hl-kind').selectOption('gainers');
  await expect(page.getByTestId('hl-metric-NVDA')).toHaveText('+3.00%');
});

test('switches kind and universe, and keeps the choice', async ({ page }) => {
  const hotlists = await boot(page);
  await openMovers(page);

  await page.getByTestId('hl-kind').selectOption('unusualVolume');
  await expect(movers(page)).toHaveCount(2);
  await expect(page.getByTestId('hl-metric-AAPL')).toHaveText('3.20x');
  await expect(page.locator('.hl-head')).toContainText('RelVol');

  await page.getByTestId('hl-kind').selectOption('oversold');
  await expect(page.getByTestId('hl-metric-AAPL')).toHaveText('27');
  await expect(movers(page)).toHaveCount(1);

  await page.getByTestId('hl-universe').selectOption('etfs');
  await expect
    .poll(() => hotlists.requests.at(-1))
    .toMatchObject({ kind: 'oversold', universe: 'etfs' });

  // An empty ranking says so and points to the screener.
  await page.getByTestId('hl-kind').selectOption('gapDown');
  await expect(page.getByTestId('hl-none')).toBeVisible();
  await expect(page.getByTestId('hl-open-screener')).toBeVisible();

  await page.reload();
  await page.waitForFunction(() => window.chart?.getState() != null);
  await openMovers(page);
  await expect(page.getByTestId('hl-kind')).toHaveValue('gapDown');
  await expect(page.getByTestId('hl-universe')).toHaveValue('etfs');
});

test('clicking or pressing Enter on a row opens the symbol in the chart', async ({ page }) => {
  await boot(page);
  await openMovers(page);
  await page.getByTestId('hl-row-MSFT').click();
  await expect.poll(() => chartSymbol(page)).toBe('MSFT');

  await openMovers(page);
  await expect(page.getByTestId('hl-row-MSFT')).toHaveAttribute('aria-current', 'true');
  await page.getByTestId('hl-row-NVDA').focus();
  await page.keyboard.press('Enter');
  await expect.poll(() => chartSymbol(page)).toBe('NVDA');
});

test('row menu offers the watchlist and alert actions', async ({ page }) => {
  await boot(page);
  await openMovers(page);
  await page.getByTestId('hl-row-MSFT').click({ button: 'right' });
  const menu = page.getByRole('menu');
  await expect(menu.getByRole('menuitem', { name: 'Open in chart' })).toBeVisible();
  await expect(menu.getByRole('menuitem', { name: 'Add to watchlist…' })).toBeVisible();
  await expect(menu.getByRole('menuitem', { name: 'Add alert…' })).toBeVisible();
});

test('without a snapshot it explains and links to the screener', async ({ page }) => {
  await mockMarket(page, { quotes: QUOTES, screener: { mode: 'first_run' } });
  await mockHotlists(page, { asOf: null });
  await mockBreadth(page, { universes: [] });
  await page.goto('/?feed=synthetic');
  await openMovers(page);
  await expect(page.getByTestId('ov-movers-empty')).toContainText('being built');
  await page.getByTestId('hl-open-screener').click();
  await expect(page.getByTestId('scr-root')).toBeVisible();
});

test('the hotlists command opens the movers', async ({ page }) => {
  await boot(page);
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+k' : 'Control+k');
  await page.getByRole('combobox').fill('Show movers and hotlists');
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('ov-movers')).toBeVisible();
});
