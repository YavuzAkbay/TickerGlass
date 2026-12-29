import { expect, test } from './fixtures';
import { mockMarket } from './market';
import type { Page } from '@playwright/test';

const day = 86_400;
// A fixed Tuesday, so the months the tests move through do not depend on when they run.
const NOW = new Date('2026-12-01T15:00:00Z');
const today = Date.parse('2026-12-01T00:00:00Z') / 1000;

const company = (symbol: string, offset: number, extra: Record<string, unknown> = {}) => ({
  symbol,
  name: `${symbol} Inc`,
  kind: 'earnings',
  t: today + offset * day,
  mcap: 1e11,
  ...extra,
});

async function open(page: Page) {
  await page.route('**/api/calendar?*', (route) =>
    route.fulfill({
      json: {
        scope: 'watchlists',
        start: today - day,
        end: today + 90 * day,
        items: [
          company('MSFT', 0),
          company('KO', 7, { kind: 'dividend', yieldPct: 3.1 }),
          company('NVDA', 8, { mcap: 3e12 }),
        ],
      },
    }),
  );
  await page.route('**/api/calendar/macro?*', (route) =>
    route.fulfill({
      json: {
        enabled: true,
        start: today,
        end: today + 91 * day,
        sources: [],
        items: [
          {
            slug: 'cpi',
            title: 'Consumer Price Index',
            period: 'November',
            impact: 'high',
            t: today + 7 * day + 13.5 * 3600,
            source: 'bls',
          },
        ],
      },
    }),
  );
  await page.route('**/api/peers/**', (route) => route.fulfill({ json: { rows: [] } }));
  await page.locator('.nav-rail [role="tab"]#nav-tab-calendar').click();
  await expect(page.getByTestId('cal-panel')).toBeVisible();
}

test.beforeEach(async ({ page }) => {
  await page.clock.setFixedTime(NOW);
  await mockMarket(page);
  await page.goto('/?feed=synthetic');
  await expect(page.getByRole('tablist', { name: 'Panels' })).toBeVisible();
  await open(page);
});

const cell = (page: Page, date: string) => page.getByTestId(`cal-day-${date}`);
const month = (page: Page) => page.getByTestId('cal-month');

test('days are chosen with the keyboard and the agenda follows', async ({ page }) => {
  await expect(month(page)).toHaveText('December 2026');
  await expect(page.getByTestId('cal-today')).toHaveCount(0);
  await expect(cell(page, '2026-12-08')).toHaveAccessibleName(
    'Tuesday, December 8, 2 events, high importance',
  );

  await cell(page, '2026-12-01').focus();
  await page.keyboard.press('ArrowDown');
  await expect(cell(page, '2026-12-08')).toBeFocused();
  await page.keyboard.press('End');
  await expect(cell(page, '2026-12-13')).toBeFocused();
  await page.keyboard.press('Home');
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('Enter');
  await expect(cell(page, '2026-12-08')).toHaveAttribute('aria-pressed', 'true');
  await expect(cell(page, '2026-12-08')).toBeFocused();
  await expect(page.getByTestId('macro-row-cpi')).toBeVisible();
  await expect(page.getByTestId('cal-row-KO')).toContainText('Dividend 3.10%');
  await expect(page.getByTestId('cal-row-MSFT')).toHaveCount(0);

  await page.keyboard.press('PageDown');
  await expect(month(page)).toHaveText('January 2027');
  await expect(cell(page, '2027-01-08')).toBeFocused();
  await page.keyboard.press('Space');
  await expect(page.getByTestId('cal-group-2027-01-08')).toContainText('Nothing scheduled');

  await page.getByTestId('cal-today').click();
  await expect(month(page)).toHaveText('December 2026');
  await expect(page.getByTestId('cal-next')).toBeFocused();
  await expect(cell(page, '2026-12-01')).toHaveAttribute('aria-pressed', 'true');
});

test('the arrows stop at the first and last month', async ({ page }) => {
  const next = page.getByTestId('cal-next');
  await expect(page.getByTestId('cal-prev')).toHaveAttribute('aria-disabled', 'true');
  await next.click();
  await expect(month(page)).toHaveText('January 2027');
  await expect(cell(page, '2027-01-01')).toHaveAttribute('aria-pressed', 'true');
  await next.click();
  await expect(month(page)).toHaveText('February 2027');
  // The 90th day is Feb 28.
  await expect(next).toHaveAttribute('aria-disabled', 'true');
});

test('the filter hides a kind of event and counts it', async ({ page }) => {
  await expect(page.getByTestId('macro-row-cpi')).toBeVisible();
  await page.getByTestId('cal-filter').click();
  await page.getByTestId('cal-filter-economic').click();
  await expect(page.getByTestId('macro-row-cpi')).toHaveCount(0);
  await expect(page.getByTestId('cal-filter')).toContainText('Filter 1');
});

test('a symbol opens on the chart, its fundamentals from the row', async ({ page }) => {
  await page.getByTestId('cal-row-NVDA').click();
  await expect(page.getByTestId('cal-row-NVDA')).toHaveAttribute('aria-current', 'true');
  await page.getByTestId('cal-row-KO').hover();
  await page.getByTestId('cal-fund-KO').click();
  await expect(page.locator('#nav-tab-fundamentals')).toHaveAttribute('aria-selected', 'true');
});

test('late in a month the first page runs on into the next', async ({ page }) => {
  await page.clock.setFixedTime(new Date('2026-12-29T15:00:00Z'));
  // The panel is open again after a reload.
  await page.reload();
  await expect(month(page)).toHaveText('December to January');
  await expect(cell(page, '2026-12-21')).toHaveCount(0);
  await cell(page, '2027-01-05').click();
  await expect(month(page)).toHaveText('December to January');
  await expect(cell(page, '2027-01-05')).toHaveAttribute('aria-pressed', 'true');
  await page.getByTestId('cal-next').click();
  await expect(month(page)).toHaveText('January 2027');
  await cell(page, '2027-01-06').click();
  await expect(month(page)).toHaveText('January 2027');
});
