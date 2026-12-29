import type { Page } from '@playwright/test';
import { expect, test } from './fixtures';
import { mockBreadth, mockHotlists, mockMarket, mockSnapshots, quote } from './market';

/** Sections open docked beside the chart or fill the window left of the rail. */

const topBar = (page: Page) => page.getByRole('toolbar', { name: 'Chart toolbar' });
const size = (page: Page) => page.locator('[data-testid="section-size"]:visible');
const chart = (page: Page) => page.locator('.center');
const panel = (page: Page) => page.locator('#nav-panel');

test.beforeEach(async ({ page }) => {
  await mockMarket(page, { quotes: { AAPL: quote('AAPL', 98, 100) } });
  await mockSnapshots(page, {});
  await mockHotlists(page, {});
  await mockBreadth(page, {});
  await page.goto('/?feed=synthetic');
  await page.waitForFunction(
    () => (window as unknown as { chart?: { getState(): unknown } }).chart?.getState() != null,
  );
});

test('a section expands over the chart and docks again, keeping rail and top bar', async ({
  page,
}) => {
  await page.locator('[data-panel="portfolio"]').click();
  const docked = (await panel(page).boundingBox())!;
  await size(page).click();

  await expect(chart(page)).toBeHidden();
  await expect(topBar(page)).toBeVisible();
  await expect
    .poll(async () => (await panel(page).boundingBox())!.width)
    .toBeGreaterThan(docked.width * 2);
  expect((await panel(page).boundingBox())!.x).toBeLessThanOrEqual(1);

  // The size carries over to the next section that has one, not to those that do not.
  await page.locator('[data-panel="strategy"]').click();
  await expect(chart(page)).toBeHidden();
  for (const id of ['notes', 'alerts']) {
    await page.locator(`[data-panel="${id}"]`).click();
    await expect(chart(page)).toBeVisible();
  }

  await page.locator('[data-panel="portfolio"]').click();
  await expect(chart(page)).toBeHidden();
  await page.locator('.nav-title').click();
  await page.keyboard.press('Escape');
  await expect(chart(page)).toBeVisible();
  await expect(panel(page)).toBeVisible();
});

test('the shortcut switches the size', async ({ page }) => {
  await page.locator('[data-panel="portfolio"]').click();
  await page.keyboard.press('Alt+Shift+E');
  await expect(chart(page)).toBeHidden();
  await page.keyboard.press('Alt+Shift+E');
  await expect(chart(page)).toBeVisible();
});

test('a screen docks beside the chart, and a rail tab replaces it', async ({ page }) => {
  await page.getByTestId('nav-open-screener').click();
  await expect(chart(page)).toBeHidden();
  await expect(topBar(page)).toBeVisible();
  await expect(page.getByTestId('nav-open-screener')).toHaveAttribute('aria-current', 'page');

  await size(page).click();
  await expect(chart(page)).toBeVisible();
  const screen = (await page.getByTestId('scr-root').boundingBox())!;
  const center = (await chart(page).boundingBox())!;
  expect(screen.width).toBeLessThanOrEqual(480);
  expect(center.x + center.width).toBeLessThanOrEqual(screen.x + 1);

  await page.locator('[data-panel="alerts"]').click();
  await expect(page.getByTestId('scr-root')).toHaveCount(0);
  await expect(panel(page)).toHaveAccessibleName('Alerts');
});

test('the watchlist expands into its page and docks back', async ({ page }) => {
  await page.locator('[data-panel="watchlist"]').click();
  await page.getByTestId('nav-open-watchlists').click();
  await expect(page.locator('.wlp-root')).toBeVisible();
  await page.keyboard.press('Alt+Shift+E');
  await expect(page.locator('.wlp-root')).toHaveCount(0);
  await expect(panel(page)).toHaveAccessibleName('Watchlist');
});
