/**
 * Phone layout of the surfaces (roadmap D7d, part B): screener, watchlists page, overview and
 * portfolio at portrait and landscape phone sizes, by tap only.
 */
import type { Locator, Page } from '@playwright/test';
import { expect, test } from './fixtures';
import { mockBreadth, mockHotlists, mockMarket, mockSnapshots, quote } from './market';
import { seedActiveList, type MockServer } from './persistence';

// A mouse user has classic (space-taking) scrollbars, which headless Chromium hides by default.
test.use({ launchOptions: { ignoreDefaultArgs: ['--hide-scrollbars'] } });

declare global {
  interface Window {
    chart: import('@tickerglass/engine').Chart;
  }
}

const QUOTES = {
  AAPL: quote('AAPL', 101, 100),
  MSFT: quote('MSFT', 98, 100),
  NVDA: quote('NVDA', 101, 100),
  TSLA: quote('TSLA', 260, 250),
};

const T = '2026-01-01T00:00:00.000Z';

async function mockPortfolio(page: Page) {
  const tx = {
    id: 't1',
    seq: 1,
    portfolioId: 'p1',
    kind: 'buy',
    time: '2025-01-02T15:00:00Z',
    symbol: 'AAPL',
    quantity: 10,
    price: 50,
    amount: null,
    fee: 0,
    currency: 'USD',
    note: null,
    source: 'manual',
    externalId: null,
    importBatch: null,
    revision: 1,
    createdAt: T,
    updatedAt: T,
  };
  const portfolio = {
    id: 'p1',
    name: 'Long-term',
    baseCurrency: 'USD',
    benchmark: 'SPY',
    costMethod: 'fifo',
    targets: null,
    revision: 1,
    createdAt: T,
    updatedAt: T,
  };
  await page.route(/\/api\/(portfolios|transactions)(\/|$|\?)/, (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/portfolios') return route.fulfill({ json: [portfolio] });
    return route.fulfill({ json: path.endsWith('/transactions') ? [tx] : [] });
  });
}

async function boot(page: Page, server: MockServer) {
  server.watchlists.set('wl-tech', {
    id: 'wl-tech',
    name: 'Tech',
    revision: 1,
    createdAt: T,
    updatedAt: T,
    items: ['AAPL', 'MSFT'].map((symbol) => ({ type: 'symbol', symbol })),
  });
  server.settings.set('watchlist.prefs', { columns: ['last', 'change'], sort: null });
  await seedActiveList(page, 'wl-tech');
  await mockMarket(page, { quotes: QUOTES, screener: { mode: 'server' } });
  await mockHotlists(page);
  await mockSnapshots(page, { rows: {} });
  await mockBreadth(page);
  await mockPortfolio(page);
  await page.goto('/?feed=synthetic');
  await page.waitForFunction(() => window.chart?.getState() != null);
}

/** Tap a tab bar entry, going through "More" when it does not fit. */
async function tapEntry(page: Page, entry: string, name: RegExp) {
  await expect(page.locator('.nav-rail')).toBeVisible();
  const direct = page.locator(entry);
  if (await direct.isVisible()) return direct.tap();
  await page.locator('.nav-rail').getByRole('button', { name: 'More' }).tap();
  await page.getByRole('menuitem', { name }).tap();
}
const openSection = (page: Page, id: string, name: RegExp) =>
  tapEntry(page, `[data-panel="${id}"]`, name);
const openScreener = (page: Page) =>
  tapEntry(page, '[data-testid="nav-open-screener"]', /screener/i);
const openOverview = (page: Page) =>
  tapEntry(page, '[data-testid="nav-open-overview"]', /overview/i);
async function openWatchlistsPage(page: Page) {
  await openSection(page, 'watchlist', /watchlist/i);
  await page.getByTestId('nav-open-watchlists').tap();
  await expect(page.getByTestId('wlp-root')).toBeVisible();
}

const expectNoPageOverflow = async (page: Page) =>
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth),
  ).toBeLessThanOrEqual(0);

/** The whole control is on screen (after scrolling its own scroller) and nothing covers it. */
async function expectTappable(control: Locator) {
  await control.tap({ trial: true });
  await expect(control).toBeInViewport({ ratio: 0.99 });
}

/** Close an open menu or popover by tapping its backdrop. */
const dismiss = async (page: Page) => {
  await page
    .locator('.io-popover-backdrop')
    .last()
    .tap({ position: { x: 5, y: 5 } });
  await expect(page.locator('.io-popover')).toHaveCount(0);
};

const scrollSideways = (page: Page, prefix: 'scr' | 'wlp') =>
  page.locator(`.${prefix}-body`).evaluate((el) => {
    el.scrollLeft = 150;
    return el.scrollLeft;
  });

/** Every header cell sits exactly over its body cell, at the given horizontal scroll. */
async function expectAligned(
  page: Page,
  prefix: 'scr' | 'wlp',
  row: string,
  scroll: number,
  pinned = true,
) {
  await expect
    .poll(() => page.locator(`.${prefix}-head`).evaluate((el) => el.scrollLeft))
    .toBe(scroll);
  const boxes = (els: Element[]) =>
    els.map((el) => {
      const r = el.getBoundingClientRect();
      // A change pill hugs its number: only its right edge belongs to the column.
      const pill = /-pill\b/.test(el.className);
      return { pill, x: Math.round(r.x), right: Math.round(r.right) };
    });
  const head = await page.locator(`.${prefix}-head > *`).evaluateAll(boxes);
  const body = await page.getByTestId(row).locator(':scope > [role="gridcell"]').evaluateAll(boxes);
  expect(body.map((c, i) => [c.pill ? head[i]?.x : c.x, c.right])).toEqual(
    head.map((c) => [c.x, c.right]),
  );
  // Phone: the symbol column is pinned to the table's left edge once scrolled.
  if (scroll > 0 && pinned) {
    const left = await page
      .locator(`.${prefix}-head`)
      .evaluate((el) => el.getBoundingClientRect().x);
    expect(head[0]!.x).toBe(Math.round(left));
  }
}

/** A real touch drag (Chromium's input pipeline, so pointer events fire as on a phone). */
async function finger(page: Page, from: [number, number], to: [number, number]) {
  const cdp = await page.context().newCDPSession(page);
  const send = (type: 'touchStart' | 'touchMove' | 'touchEnd', p?: [number, number]) =>
    cdp.send('Input.dispatchTouchEvent', {
      type,
      touchPoints: p ? [{ x: p[0], y: p[1] }] : [],
    });
  await send('touchStart', from);
  for (let i = 1; i <= 8; i++)
    await send('touchMove', [
      from[0] + ((to[0] - from[0]) * i) / 8,
      from[1] + ((to[1] - from[1]) * i) / 8,
    ]);
  await send('touchEnd');
}

/** Swipe the open detail sheet away by its header, then open another row: it sits where it did. */
async function expectSwipeThenReopen(page: Page, prefix: 'scr' | 'wlp', other: string) {
  const detail = page.getByTestId(`${prefix}-detail`);
  await expect(detail).toBeVisible();
  await page.waitForTimeout(250);
  const before = (await detail.boundingBox())!;
  const head = (await page.locator(`.${prefix}-detail-id`).boundingBox())!;
  const from: [number, number] = [head.x + 20, head.y + 10];
  await finger(page, from, [from[0], from[1] + before.height * 0.8]);
  await expect(detail).toBeHidden();
  await page.getByTestId(other).tap({ position: { x: 40, y: 10 } });
  await expect(detail).toBeVisible();
  await expect.poll(async () => (await detail.boundingBox())!.y).toBe(before.y);
  expect(await detail.evaluate((el) => (el as HTMLElement).style.translate)).toBe('');
}

test.describe('desktop, mouse', () => {
  test.use({ viewport: { width: 800, height: 600 } });

  for (const [prefix, screen, row] of [
    ['scr', 'screener', 'scr-row-AAPL'],
    ['wlp', 'watchlists', 'wlp-row-AAPL'],
  ] as const) {
    test(`${screen}: the far right is reachable and the header stays aligned`, async ({
      page,
      server,
    }) => {
      await boot(page, server);
      await page.locator('[data-panel="watchlist"]').click();
      await page.getByTestId(`nav-open-${screen}`).click();
      await expect(page.getByTestId(row)).toBeVisible();
      const body = page.locator(`.${prefix}-body`);
      // Classic scrollbar, or the check says nothing.
      expect(await body.evaluate((el: HTMLElement) => el.offsetWidth - el.clientWidth)).toBe(8);
      const max = await body.evaluate((el) => {
        el.scrollLeft = 1e6;
        return el.scrollLeft;
      });
      expect(max).toBeGreaterThan(0);
      // No write-back from a header with a shorter range.
      await page.waitForTimeout(300);
      expect(await body.evaluate((el) => [el.scrollLeft, el.scrollWidth - el.clientWidth])).toEqual(
        [max, max],
      );
      await expectAligned(page, prefix, row, max, false);
    });
  }
});

const SIZES = [
  { name: 'portrait', viewport: { width: 390, height: 844 } },
  { name: 'landscape', viewport: { width: 844, height: 390 } },
];

for (const { name, viewport } of SIZES) {
  test.describe(name, () => {
    test.use({ viewport, isMobile: true, hasTouch: true });

    test('screener: every control by tap, header follows, a row opens the sheet', async ({
      page,
      server,
    }) => {
      await boot(page, server);
      await openScreener(page);
      await expect(page.getByTestId('scr-row-AAPL')).toBeVisible();

      for (const id of ['scr-back', 'scr-view-heatmap', 'scr-more'])
        await expectTappable(page.getByTestId(id));
      for (const id of ['scr-screens-btn', 'scr-more']) {
        await page.getByTestId(id).tap();
        await expect(page.locator('.io-popover').first()).toBeVisible();
        await dismiss(page);
      }
      // In portrait the recipe folds into one line; landscape keeps it as a column.
      const folded = name === 'portrait';
      if (folded) await page.getByTestId('scr-recipe-toggle').tap();
      await page.getByTestId('scr-universe-btn').tap();
      await expect(page.locator('.io-popover').first()).toBeVisible();
      await dismiss(page);
      await page.getByTestId('scr-rules-btn').tap();
      await expect(page.locator('#scr-rules-btn-panel')).toBeVisible();
      await page.getByTestId('scr-rules-btn').tap();
      if (folded) await page.getByTestId('scr-recipe-toggle').tap();
      for (const id of ['scr-pagesize-btn', 'scr-page-info'])
        await expect(page.getByTestId(id)).toBeInViewport({ ratio: 0.99 });
      await expectNoPageOverflow(page);

      // Scrolling the rows sideways moves the header with them; the symbol column stays put.
      await expectAligned(page, 'scr', 'scr-row-AAPL', 0);
      const scrolled = await scrollSideways(page, 'scr');
      // Portrait must overflow, or the scrolled check says nothing.
      if (name === 'portrait') expect(scrolled).toBeGreaterThan(0);
      await expectAligned(page, 'scr', 'scr-row-AAPL', scrolled);

      const row = page.getByTestId('scr-row-AAPL');
      const detail = page.getByTestId('scr-detail');
      await row.tap({ position: { x: 40, y: 10 } });
      await expect(detail).toBeVisible();
      // Back closes the sheet, not the screen.
      await page.goBack();
      await expect(detail).toBeHidden();
      await expect(page.getByTestId('scr-root')).toBeVisible();
      // Another row: a second quick tap on the same one would count as a double tap (open).
      await page.getByTestId('scr-row-MSFT').tap({ position: { x: 40, y: 10 } });
      await expectSwipeThenReopen(page, 'scr', 'scr-row-NVDA');
      await expectNoPageOverflow(page);
      const open = detail.getByRole('button', { name: 'Open in chart' });
      await open.tap();
      await expect(page.getByTestId('scr-root')).toBeHidden();
      expect(await page.evaluate(() => window.chart.getState().symbol)).toBe('NVDA');
    });

    test('watchlists page: nothing wraps or cuts, columns move from the menu', async ({
      page,
      server,
    }) => {
      await boot(page, server);
      await openWatchlistsPage(page);
      const add = page.locator('.wlp-add');
      expect((await add.boundingBox())!.height).toBeLessThanOrEqual(41);
      await expectTappable(add);
      const symbol = page.getByTestId('wlp-row-AAPL').locator('.wlp-sym-text');
      expect(await symbol.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0);

      // The header follows the rows sideways; the symbol column stays put.
      await expectAligned(page, 'wlp', 'wlp-row-AAPL', 0);
      const scrolled = await scrollSideways(page, 'wlp');
      if (name === 'portrait') expect(scrolled).toBeGreaterThan(0);
      await expectAligned(page, 'wlp', 'wlp-row-AAPL', scrolled);

      const headers = page.locator('.wlp-head [data-col]');
      await expect(headers.first()).toHaveAttribute('data-col', 'name');
      await expect(headers.first()).toHaveAttribute('draggable', 'false');
      await page.getByTestId('wlp-more').tap();
      await page.getByRole('menuitem', { name: 'Columns' }).tap();
      await page.getByRole('menuitem', { name: 'Move columns' }).tap();
      await page.getByRole('menuitem', { name: 'Company name', exact: true }).last().tap();
      await page.getByRole('menuitem', { name: 'Move right' }).tap();
      await expect(headers.first()).toHaveAttribute('data-col', 'last');
      await expectNoPageOverflow(page);

      await page.getByTestId('wlp-row-AAPL').tap({ position: { x: 40, y: 10 } });
      await expectSwipeThenReopen(page, 'wlp', 'wlp-row-MSFT');
    });

    test('overview: the universe control is whole and tappable', async ({ page, server }) => {
      await boot(page, server);
      await openOverview(page);
      const header = page.locator('.ov-header');
      await expect(header).toBeVisible();
      const box = (await header.boundingBox())!;
      for (const id of ['sp500', 'ndx100', 'stocks']) {
        const button = page.getByTestId(`ov-universe-${id}`);
        await expectTappable(button);
        const b = (await button.boundingBox())!;
        // The button answers over the full 40px of the switch around it.
        const hit = await button.evaluate((el) => {
          const r = el.getBoundingClientRect();
          const mid = (r.top + r.bottom) / 2;
          return [-19, 0, 19].every((dy) =>
            el.contains(document.elementFromPoint(r.left + r.width / 2, mid + dy)),
          );
        });
        expect(hit).toBe(true);
        expect(b.y).toBeGreaterThanOrEqual(box.y);
        expect(b.y + b.height).toBeLessThanOrEqual(box.y + box.height);
      }
      await expectNoPageOverflow(page);
    });

    test('portfolio: a visible "…" opens the position and transaction menus', async ({
      page,
      server,
    }) => {
      await boot(page, server);
      await openSection(page, 'portfolio', /portfolio/i);
      const more = page.getByRole('button', { name: 'More actions for AAPL' });
      await more.tap();
      await expect(page.getByRole('menuitem', { name: 'Close position' })).toBeVisible();
      await dismiss(page);
      await expectNoPageOverflow(page);

      await page.getByRole('tab', { name: 'Activity' }).tap();
      await page.getByRole('button', { name: /^More actions for buy AAPL, .*2025/ }).tap();
      await expect(page.getByRole('menuitem', { name: 'Duplicate' })).toBeVisible();
      await expectNoPageOverflow(page);
    });
  });
}
