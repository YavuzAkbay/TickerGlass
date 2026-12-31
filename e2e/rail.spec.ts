import { expect, test } from './fixtures';
import { mockMarket } from './market';

const RAIL_ORDER = [
  'watchlist',

  'alerts',
  'digest',
  'calendar',
  'timeline',
  'fundamentals',
  'options',
  'orderFlow',
  'notes',
  'objectTree',
  'dataWindow',
  'strategy',
  'portfolio',
];

test.beforeEach(async ({ page }) => {
  await mockMarket(page);
  await page.goto('/?feed=synthetic');
  await page.waitForFunction(
    () => (window as unknown as { chart?: { store: { length: number } } }).chart?.store.length,
  );
  await expect(page.getByRole('tablist', { name: 'Panels' })).toBeVisible();
});

const fly = (page: import('@playwright/test').Page) => page.locator('.nav-fly');
const expanded = /^true$/;

test('rail lists the panels in their groups', async ({ page }) => {
  const ids = await page
    .locator('.nav-rail [role="tab"]')
    .evaluateAll((els) => els.map((el) => el.getAttribute('data-panel')));
  expect(ids.filter((id) => id !== 'ai')).toEqual(RAIL_ORDER);
  await expect(page.locator('.nav-group')).toHaveText(['Markets', 'Symbol', 'Chart', 'Tools']);
  const tab = page.getByRole('tab', { name: 'Fundamentals', exact: true });
  await expect(tab).toHaveAccessibleDescription('Financials by quarter');
});

test('hovering opens the rail over the content without moving anything', async ({ page }) => {
  const tab = page.locator('#nav-tab-alerts');
  const icon = tab.locator('.nav-icon');
  const chart = page.getByRole('img', { name: /^Chart: / });
  const iconBefore = await icon.boundingBox();
  const chartBefore = await chart.boundingBox();

  await expect(fly(page)).not.toHaveAttribute('data-expanded', expanded);
  await tab.hover();
  await expect(fly(page)).toHaveAttribute('data-expanded', expanded);
  await expect(tab.getByText('Price and indicator triggers')).toBeVisible();
  await expect.poll(async () => (await fly(page).boundingBox())?.width).toBe(224);

  expect(await icon.boundingBox()).toEqual(iconBefore);
  expect(await chart.boundingBox()).toEqual(chartBefore);

  await page.mouse.move(200, 300);
  await expect(fly(page)).not.toHaveAttribute('data-expanded', expanded);
});

test('a pointer that only passes over the rail does not open it', async ({ page }) => {
  await page.clock.install();
  const box = await page.locator('#nav-tab-alerts').boundingBox();
  if (!box) throw new Error('no rail tab');
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.clock.runFor(100);
  await page.mouse.move(200, 300);
  await page.clock.runFor(500);
  await expect(fly(page)).not.toHaveAttribute('data-expanded', expanded);
});

test('Escape and a click close it until the pointer leaves and returns', async ({ page }) => {
  const tab = page.locator('#nav-tab-notes');
  await tab.hover();
  await expect(fly(page)).toHaveAttribute('data-expanded', expanded);
  await page.keyboard.press('Escape');
  await expect(fly(page)).not.toHaveAttribute('data-expanded', expanded);

  await page.mouse.move(200, 300);
  await tab.hover();
  await expect(fly(page)).toHaveAttribute('data-expanded', expanded);
  // Click the icon, so the pointer is still on the rail once it has closed.
  await tab.locator('.nav-icon').click();
  await expect(page.getByRole('tabpanel')).toHaveAccessibleName('Notes');
  await expect(fly(page)).not.toHaveAttribute('data-expanded', expanded);
  // Still resting on the rail: it must not come back.
  await tab.locator('.nav-icon').hover({ position: { x: 10, y: 10 } });
  await page.waitForTimeout(400);
  await expect(fly(page)).not.toHaveAttribute('data-expanded', expanded);

  await page.mouse.move(200, 300);
  await tab.hover();
  await expect(fly(page)).toHaveAttribute('data-expanded', expanded);
});

test('keyboard focus opens it; Escape closes it and keeps the focus', async ({ page }) => {
  const watchlist = page.locator('#nav-tab-watchlist');
  await page.getByRole('button', { name: 'Desks' }).focus();
  // Market leads the rail; the panel tabs follow.
  await page.keyboard.press('Tab');
  await expect(page.getByTestId('nav-open-overview')).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(watchlist).toBeFocused();
  await expect(fly(page)).toHaveAttribute('data-expanded', expanded);

  await page.keyboard.press('ArrowDown');
  await expect(page.locator('#nav-tab-alerts')).toBeFocused();
  await expect(fly(page)).toHaveAttribute('data-expanded', expanded);

  await page.keyboard.press('Escape');
  await expect(fly(page)).not.toHaveAttribute('data-expanded', expanded);
  await expect(page.locator('#nav-tab-alerts')).toBeFocused();
});

test('reduced motion opens it without a transition', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const duration = await fly(page).evaluate((el) => getComputedStyle(el).transitionDuration);
  expect(parseFloat(duration)).toBeLessThan(0.01);
});

test.describe('touch', () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 1100, height: 800 } });

  test('a tap selects the panel and never opens the overlay', async ({ page }) => {
    await page.locator('#nav-tab-notes').tap();
    await expect(page.getByRole('tabpanel')).toHaveAccessibleName('Notes');
    await page.waitForTimeout(400);
    await expect(fly(page)).not.toHaveAttribute('data-expanded', expanded);
  });
});
