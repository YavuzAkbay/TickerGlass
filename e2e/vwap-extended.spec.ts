import type { Page } from '@playwright/test';
import { expect, openIndicatorPicker, test } from './fixtures';
import { mockMarket } from './market';

declare global {
  interface Window {
    chart: import('@tickerglass/engine').Chart;
  }
}

const HINT = 'No pre/post-market volume';

/** 5-minute bars of 2026-12-23 from 04:00 to 20:00 New York; `preVolume` outside 09:30-16:00. */
async function mockBars(page: Page, preVolume: number) {
  const time = Array.from({ length: 192 }, (_, i) => Date.UTC(2026, 11, 23, 9) / 1000 + i * 300);
  const flat = (v: number) => time.map(() => v);
  await page.route('**/api/bars?*', (route) => {
    const q = new URL(route.request().url()).searchParams;
    return route.fulfill({
      json: {
        symbol: q.get('symbol'),
        interval: q.get('interval'),
        adjusted: false,
        prepost: true,
        t: time,
        o: flat(100),
        h: flat(101),
        l: flat(99),
        c: flat(100),
        v: time.map((_, i) => (i >= 66 && i < 144 ? 1000 : preVolume)),
        hasMore: false,
      },
    });
  });
  await page.route(/\/api\/symbols\/(?!search)[^/?]+$/, (route) =>
    route.fulfill({
      json: {
        symbol: decodeURIComponent(route.request().url().split('/').pop()!),
        name: 'Test',
        exchange: 'NMS',
        exchangeName: 'NasdaqGS',
        type: 'equity',
        currency: 'USD',
        timezone: 'America/New_York',
        session: '0930-1600',
        priceHint: 2,
        minTick: 0.01,
        hasIntraday: true,
      },
    }),
  );
}

async function addVwap(page: Page) {
  await page.goto('/');
  await page.waitForFunction(() => window.chart?.store.length > 0);
  await openIndicatorPicker(page);
  const search = page.getByLabel('Search indicators');
  await search.fill('Volume Weighted Average Price');
  await expect(page.locator('.ind-row').first()).toBeVisible();
  await search.press('Enter');
  await page.keyboard.press('Escape');
  const row = page.locator('.ind-legend-row', { hasText: 'VWAP' });
  await expect(row.locator('.ind-legend-value').first()).toHaveText(/\d/);
  return row;
}

test('VWAP says when the data has no volume outside regular hours', async ({ page }) => {
  await mockMarket(page);
  await mockBars(page, 0);
  const row = await addVwap(page);
  await expect(row).toContainText(HINT);
  // Only the VWAP carries it.
  await expect(page.getByText(HINT)).toHaveCount(1);
});

test('VWAP has no hint when pre-market bars carry volume', async ({ page }) => {
  await mockMarket(page);
  await mockBars(page, 50);
  const row = await addVwap(page);
  await expect(row).not.toContainText(HINT);
});
