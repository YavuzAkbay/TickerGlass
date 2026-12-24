import type { Page, Route } from '@playwright/test';
import { expect, test } from './fixtures';
import { mockMarket } from './market';

declare global {
  interface Window {
    chart: import('@tickerglass/engine').Chart;
  }
}

const DAY = 86_400;
const T0 = Math.floor(Date.UTC(2024, 0, 1) / 1000);
const PRICE: Record<string, number> = { 'TRY=X': 40, AAPL: 250 };
/** Provider matches per lower-case query. */
const MATCHES: Record<string, [string, string][]> = {
  usdtry: [
    ['TRY=X', 'USD/TRY'],
    ['USDTRY=F', 'USD/TRY future'],
  ],
  apple: [
    ['AAPL', 'Apple Inc.'],
    ['APLE', 'Apple Hospitality REIT'],
  ],
  aapl: [['AAPL', 'Apple Inc.']],
};

async function serve(page: Page) {
  await mockMarket(page);
  await page.route('**/api/symbols/*', (route) => {
    const symbol = decodeURIComponent(new URL(route.request().url()).pathname.split('/').pop()!);
    return route.fulfill({
      json: {
        symbol,
        name: symbol,
        exchange: 'NMS',
        exchangeName: 'NasdaqGS',
        type: 'EQUITY',
        currency: 'USD',
        timezone: 'America/New_York',
        session: '0930-1600',
        priceHint: 2,
        minTick: 0.01,
      },
    });
  });
  await page.route('**/api/symbols/search?**', (route) => {
    const q = new URL(route.request().url()).searchParams.get('q') ?? '';
    return route.fulfill({
      json: (MATCHES[q.toLowerCase()] ?? []).map(([symbol, name]) => ({
        symbol,
        name,
        exchange: 'X',
        type: 'EQUITY',
      })),
    });
  });
  await page.route('**/api/events/**', (route) =>
    route.fulfill({ json: { dividends: [], splits: [], earnings: [] } }),
  );
  await page.route('**/api/bars**', (route: Route) => {
    const symbol = new URL(route.request().url()).searchParams.get('symbol') ?? '';
    const t = Array.from({ length: 200 }, (_, i) => T0 + i * DAY);
    const c = t.map(() => PRICE[symbol] ?? 100);
    return route.fulfill({
      json: { t, o: c, h: c, l: c, c, v: t.map(() => 1000), hasMore: false },
    });
  });
}

async function openChart(page: Page) {
  await serve(page);
  await page.goto('/');
  await page.waitForFunction(() => window.chart?.store.length > 0);
}

async function openSearch(page: Page) {
  await openChart(page);
  await page.getByRole('button', { name: /^Symbol search/ }).click();
  return page.getByLabel('Search symbols');
}

const symbol = (page: Page) => page.evaluate(() => window.chart.getSymbol());
const preview = (page: Page) => page.locator('[data-expression]');

test('arrow down fills each symbol of a calculation, Enter charts it', async ({ page }) => {
  const input = await openSearch(page);
  await input.pressSequentially('usdtry');
  await input.press('ArrowDown'); // also right after typing, before the results are in
  await expect(input).toHaveValue('TRY=X');
  await input.press('ArrowDown');
  await expect(input).toHaveValue('USDTRY=F');
  await input.press('ArrowUp');
  await expect(input).toHaveValue('TRY=X');

  await input.pressSequentially('/');
  await expect(page.getByText('Type a symbol or number')).toBeVisible();
  await input.pressSequentially('apple');
  await expect(preview(page)).toContainText('TRY=X/AAPL');
  await input.press('ArrowDown');
  await expect(input).toHaveValue('TRY=X/AAPL');
  await input.press('Enter');

  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect.poll(() => symbol(page)).toBe('TRY=X/AAPL');
  await expect
    .poll(() => page.evaluate(() => window.chart.store.close[window.chart.store.length - 1]))
    .toBeCloseTo(0.16, 6);
  // The card shows the ratio's decimals, not the cents of a stock.
  await expect(page.getByLabel('Bar values')).toContainText('0.16000');
});

test('Enter resolves the last name without filling it in', async ({ page }) => {
  const input = await openSearch(page);
  await input.pressSequentially('0.54*apple');
  await input.press('Enter');
  await expect.poll(() => symbol(page)).toBe('0.54*AAPL');
});

test('a number can be the last operand', async ({ page }) => {
  const input = await openSearch(page);
  await input.pressSequentially('aapl');
  await input.press('ArrowDown');
  await expect(input).toHaveValue('AAPL');
  await input.pressSequentially('/125');
  await input.press('Enter');
  await expect.poll(() => symbol(page)).toBe('AAPL/125');
});

test('a hyphen after a filled symbol subtracts; a click fills the operand', async ({ page }) => {
  const input = await openSearch(page);
  await input.pressSequentially('usdtry');
  await input.press('ArrowDown');
  await expect(input).toHaveValue('TRY=X');
  await input.pressSequentially('-apple');
  await expect(input).toHaveValue('TRY=X - apple');
  await page.getByRole('option', { name: /Apple Inc/ }).click();
  await expect(input).toHaveValue('TRY=X - AAPL');
  await input.press('Enter');
  await expect.poll(() => symbol(page)).toBe('TRY=X - AAPL');
});

test.describe('command palette', () => {
  const openPalette = async (page: Page) => {
    await openChart(page);
    await page.keyboard.press('ControlOrMeta+k');
    return page.getByLabel('Search commands');
  };

  test('a typed calculation opens on Enter', async ({ page }) => {
    const input = await openPalette(page);
    await input.pressSequentially('AAPL/MSFT');
    await expect(preview(page)).toContainText('AAPL/MSFT');
    await input.press('Enter');
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect.poll(() => symbol(page)).toBe('AAPL/MSFT');
  });

  test('arrow down fills the symbols in', async ({ page }) => {
    const input = await openPalette(page);
    await input.pressSequentially('usdtry');
    await input.press('ArrowDown');
    await expect(input).toHaveValue('TRY=X');
    await input.pressSequentially('/apple');
    await input.press('ArrowDown');
    await expect(input).toHaveValue('TRY=X/AAPL');
    await input.press('Enter');
    await expect.poll(() => symbol(page)).toBe('TRY=X/AAPL');
  });

  test('typed commands still run, and arrows on commands keep the text', async ({ page }) => {
    const input = await openPalette(page);
    await input.pressSequentially('scale');
    await input.press('ArrowDown');
    await expect(input).toHaveValue('scale');
    await input.fill('dark/light');
    await expect(page.getByRole('option', { name: /dark\/light/ })).toBeVisible();
    await input.fill('k/l'); // two tickers, not "dark/light"
    await expect(preview(page)).toContainText('K/L');
    await input.fill('4h');
    await expect(page.getByRole('option', { name: /Switch to/ })).toBeVisible();
    await input.press('Enter');
    await expect(page.getByRole('dialog')).toHaveCount(0);
  });
});
