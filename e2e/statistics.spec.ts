/** Economic data (docs/statistics.md): settings, a chart with its source. Every value is invented. */
import type { Page } from '@playwright/test';
import { expect, openChartSettings, test } from './fixtures';
import { mockBars, mockMarket } from './market';

declare global {
  interface Window {
    chart: import('@tickerglass/engine').Chart;
  }
}

const TR = 'STATS:TR.PRODUCER';

/** A server with two countries; `on` holds the ticked ones. */
async function mockStatistics(page: Page) {
  const state = { on: [] as string[], puts: [] as string[][], bars: 0 };
  const area = (code: string, name: string) => ({
    code,
    name,
    aliases: code === 'TR' ? ['Turkey'] : [],
    enabled: state.on.includes(code),
    series: [
      { symbol: `STATS:${code}.PRODUCER`, name: 'Producer prices', source: 'eurostat', stored: 0 },
    ],
  });
  const overview = () => ({
    areas: [area('DE', 'Germany'), area('TR', 'Türkiye'), area('US', 'United States')],
    sources: [
      {
        id: 'eurostat',
        name: 'Eurostat',
        url: 'https://example.com/',
        licence: 'Free reuse with source',
        licenceUrl: 'https://example.com/licence',
        usedToday: 1,
        dailyCap: 200,
        lastSuccess: null,
        lastError: null,
        pausedUntil: null,
      },
    ],
    storage: { series: 0, values: 0, bytes: 0 },
    canEdit: true,
  });
  await page.route(
    (url) => url.pathname.startsWith('/api/statistics'),
    (route) => {
      if (route.request().method() === 'PUT') {
        state.on = (route.request().postDataJSON() as { areas: string[] }).areas;
        state.puts.push(state.on);
      }
      return route.fulfill({ json: overview() });
    },
  );
  const off = { status: 409, json: { detail: 'Türkiye is off.', code: 'area_not_selected' } };
  await page.route(
    (url) => decodeURIComponent(url.pathname) === `/api/symbols/${TR}`,
    (route) =>
      state.on.includes('TR')
        ? route.fulfill({
            json: {
              symbol: TR,
              name: 'Türkiye · Producer prices',
              exchange: 'STATS',
              type: 'index',
              currency: '',
              timezone: 'UTC',
              session: null,
              priceHint: 2,
              minTick: 0.01,
              hasIntraday: false,
              source: {
                id: 'eurostat',
                name: 'Eurostat',
                dataset: 'sts_inppd_m',
                datasetUrl: 'https://example.com/data',
                licence: 'Free reuse with source',
                licenceUrl: 'https://example.com/licence',
                unit: 'Index',
                form: 'index',
                decimals: 2,
                every: 'month',
                calculated: false,
                variants: [
                  { symbol: TR, change: '' },
                  { symbol: `${TR}.YOY`, change: 'YOY' },
                ],
                statement: '',
                note: '',
                fetchedAt: 1_790_000_000,
              },
            },
          })
        : route.fulfill(off),
  );
  await page.route(
    (url) => url.pathname === '/api/symbols/search',
    (route) => {
      const q = new URL(route.request().url()).searchParams.get('q') ?? '';
      return route.fulfill({ json: [{ symbol: q, name: q, exchange: 'X', type: 'index' }] });
    },
  );
  await page.route(
    (url) => url.pathname === '/api/bars' && url.searchParams.get('symbol') === TR,
    (route) => {
      if (!state.on.includes('TR')) return route.fulfill(off);
      state.bars++;
      const t = Array.from({ length: 60 }, (_, i) => Date.UTC(2021, i, 1) / 1000);
      const c = t.map((_, i) => 100 + i);
      return route.fulfill({
        json: {
          symbol: TR,
          interval: '1d',
          t,
          o: c,
          h: c,
          l: c,
          c,
          v: c.map(() => 0),
          hasMore: false,
        },
      });
    },
  );
  return state;
}

/** Type a symbol in the top search box and open it. */
async function open(page: Page, symbol: string) {
  await page.getByRole('button', { name: /^Symbol search/ }).click();
  await page.getByLabel('Search symbols').fill(symbol);
  await page.keyboard.press('Enter');
  await expect.poll(() => page.evaluate(() => window.chart.getSymbol())).toBe(symbol);
}

test('a country is turned on from the chart, and the source is always shown', async ({ page }) => {
  await mockMarket(page);
  await mockBars(page);
  const stats = await mockStatistics(page);
  await page.goto('/');
  await page.waitForFunction(() => !!window.chart);
  await expect(page.getByTestId('stat-source')).toHaveCount(0);

  // Off by default: the chart says so and leads to the setting.
  await open(page, TR);
  await expect(page.getByText('Economic data is off')).toBeVisible();
  await page.getByRole('button', { name: 'Choose countries' }).click();
  await expect(page.getByText('Countries (0 on)')).toBeVisible();
  await page.getByRole('searchbox', { name: 'Find a country' }).fill('turkey');
  await expect(page.getByRole('switch', { name: 'Germany' })).toHaveCount(0);
  await page.getByRole('switch', { name: 'Türkiye' }).click();
  await expect(page.getByText('Countries (1 on)')).toBeVisible();
  expect(stats.puts).toEqual([['TR']]);
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('stats-countries')).toHaveCount(0);

  // The chart loads by itself, with its source in the corner.
  const label = page.getByTestId('stat-source');
  await expect(label).toHaveText('Source: Eurostat');
  await expect(page.getByText('Economic data is off')).toHaveCount(0);
  await expect.poll(() => stats.bars).toBeGreaterThan(0);
  await label.click();
  await expect(page.getByText('not affiliated with or endorsed by')).toBeVisible();
  await expect(page.getByRole('link', { name: 'sts_inppd_m' })).toBeVisible();
  await page.screenshot({ path: 'test-results/stats-desktop.png' });
  await page.keyboard.press('Escape');

  // The card is one for a statistic: no trading hours, volume or open, high and low.
  const card = page.getByRole('group', { name: 'Symbol', exact: false }).first();
  await expect(card).toContainText('Türkiye · Producer prices');
  await expect(card).toContainText('159.00');
  await expect(card).toContainText('Dec 2025');
  await expect(card).toContainText('since Nov 2025');
  await expect(card).not.toContainText(/RTH|Volume/);

  // Drawn as a line, and the menu says so; another type can be picked and is remembered.
  const type = () => page.evaluate(() => window.chart.getState().chartType);
  const menu = page.getByRole('button', { name: /^Chart type/ });
  expect(await type()).toBe('line');
  await expect(menu).toHaveAccessibleName(/Line/);
  await menu.click();
  await page.getByRole('menuitem', { name: 'Candles', exact: true }).click();
  await expect.poll(type).toBe('candles');
  await menu.click();
  await page.getByRole('menuitem', { name: 'Area', exact: true }).click();
  await expect.poll(type).toBe('area');

  // Another symbol: no label.
  await open(page, 'AAPL');
  await expect(label).toHaveCount(0);
  await expect.poll(type).toBe('candles');
  await open(page, TR);
  await expect.poll(type).toBe('area');
});

test('an off country is turned on from its chart in one click', async ({ page }) => {
  await mockMarket(page);
  await mockBars(page);
  const stats = await mockStatistics(page);
  stats.on = ['DE'];
  await page.goto('/');
  await page.waitForFunction(() => !!window.chart);
  await open(page, TR);
  await page.getByRole('button', { name: 'Turn on', exact: true }).click();
  await expect(page.getByText('Economic data is off')).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => window.chart.store.length)).toBe(60);
  expect(stats.puts).toEqual([['DE', 'TR']]); // the others stay on
});

test('the source label stays on a phone', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await mockMarket(page);
  await mockBars(page);
  const stats = await mockStatistics(page);
  stats.on = ['TR'];
  await page.goto('/');
  await page.waitForFunction(() => !!window.chart);
  await open(page, TR);
  const label = page.getByTestId('stat-source');
  await expect(label).toHaveText('Source: Eurostat');
  await expect(label).toBeInViewport({ ratio: 1 });
  await page.screenshot({ path: 'test-results/stats-phone.png' });
  await label.click();
  await expect(page.getByText('not affiliated with or endorsed by')).toBeVisible();
});

test('the settings list the countries, none on', async ({ page }) => {
  await mockMarket(page);
  await mockBars(page);
  await mockStatistics(page);
  await page.goto('/');
  await openChartSettings(page);
  await page.getByRole('tab', { name: 'Data source' }).click();
  await page.getByRole('tab', { name: 'Economic data' }).click();
  await expect(page.getByRole('switch', { name: 'Germany' })).not.toBeChecked();
  await expect(page.getByRole('switch', { name: 'Türkiye' })).not.toBeChecked();
  await page.screenshot({ path: 'test-results/stats-settings.png' });
});

test('the card switches to the change over a year, and Volume is hidden', async ({ page }) => {
  await mockMarket(page);
  await mockBars(page);
  const stats = await mockStatistics(page);
  stats.on = ['TR'];
  await page.goto('/');
  await page.waitForFunction(() => !!window.chart);
  const volume = page.locator('.ind-legend').getByText('Vol', { exact: true });
  await open(page, 'AAPL');
  await expect(volume).toBeVisible();

  await open(page, TR);
  const show = page.getByRole('group', { name: 'Show as' });
  await expect(show.getByRole('button', { name: 'Level' })).toHaveAttribute('aria-pressed', 'true');
  await expect(volume).toHaveCount(0);
  await show.getByRole('button', { name: 'Yearly change' }).click();
  await expect.poll(() => page.evaluate(() => window.chart.getSymbol())).toBe(`${TR}.YOY`);

  await open(page, 'AAPL');
  await expect(volume).toBeVisible();
});

test('the terms of the US agency are shown where the United States is turned on', async ({
  page,
}) => {
  await mockMarket(page);
  await mockBars(page);
  await mockStatistics(page);
  await page.goto('/');
  await openChartSettings(page);
  await page.getByRole('tab', { name: 'Data source' }).click();
  await page.getByRole('tab', { name: 'Economic data' }).click();
  await expect(page.getByTestId('stats-terms')).toHaveCount(1);
  await expect(page.getByRole('link', { name: 'Read the terms' })).toHaveAttribute(
    'href',
    'https://www.bls.gov/developers/termsOfService.htm',
  );
});
