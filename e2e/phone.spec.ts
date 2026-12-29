import type { Page } from '@playwright/test';
import { expect, test } from './fixtures';
import { mockMarket } from './market';

/** Phone shell: Back button, tab bar, sheets, long press and hit areas, portrait and landscape. */

const depth = (page: Page) =>
  page.evaluate(() => (history.state as { tgDepth?: number } | null)?.tgDepth ?? 0);
const back = (page: Page) => page.evaluate(() => history.back());

/** A real finger (the browser derives pointer events and clicks from it). */
async function finger(page: Page, from: [number, number], to = from, holdMs = 0) {
  const cdp = await page.context().newCDPSession(page);
  const send = (type: string, p?: [number, number]) =>
    cdp.send('Input.dispatchTouchEvent', {
      type: type as 'touchStart',
      touchPoints: p ? [{ x: p[0], y: p[1] }] : [],
    });
  await send('touchStart', from);
  if (holdMs) await page.waitForTimeout(holdMs);
  if (to !== from) {
    for (let i = 1; i <= 8; i++) {
      await send('touchMove', [
        from[0] + ((to[0] - from[0]) * i) / 8,
        from[1] + ((to[1] - from[1]) * i) / 8,
      ]);
      await page.waitForTimeout(16);
    }
  }
  await send('touchEnd');
  await cdp.detach();
}

async function middle(page: Page, selector: string): Promise<[number, number]> {
  const box = await page.locator(selector).first().boundingBox();
  if (!box) throw new Error(`not shown: ${selector}`);
  return [box.x + box.width / 2, box.y + box.height / 2];
}

const noOverflow = async (page: Page) =>
  expect(
    await page.evaluate(() => [
      document.documentElement.scrollWidth - innerWidth,
      document.documentElement.scrollHeight - innerHeight,
    ]),
  ).toEqual([0, 0]);

/** The control answers 19px away from its centre in every direction. */
async function expectTarget(page: Page, selector: string) {
  await expect(page.locator(selector).first()).toBeVisible();
  // Polled: the control can still move while late data lays out around it.
  const misses = () =>
    page
      .locator(selector)
      .first()
      .evaluate((el) => {
        const r = el.getBoundingClientRect();
        const x = r.x + r.width / 2;
        const y = r.y + r.height / 2;
        return (
          [
            [-19, 0],
            [19, 0],
            [0, -19],
            [0, 19],
          ] as const
        ).filter(([dx, dy]) => !el.contains(document.elementFromPoint(x + dx, y + dy)));
      });
  await expect.poll(misses, { message: selector }).toEqual([]);
}

const sheet = (page: Page) => page.locator('.nav-panel.sheet');
const menu = (page: Page) => page.locator('.io-popover.io-sheet [role="menu"]').first();
const tab = (page: Page, name: string) => page.getByRole('tab', { name, exact: true });

const topMore = (page: Page) =>
  page.getByRole('toolbar', { name: 'Chart toolbar' }).getByRole('button', { name: 'More' });

async function boot(page: Page) {
  await mockMarket(page);
  await page.goto('/?feed=synthetic');
  await page.waitForFunction(
    () => (window as unknown as { chart?: { store: { length: number } } }).chart?.store.length,
  );
  await expect(page.getByRole('tablist', { name: 'Panels' })).toBeVisible();
}

for (const [name, width, height] of [
  ['portrait', 390, 844],
  ['landscape', 844, 390],
] as const) {
  test.describe(name, () => {
    test.use({ viewport: { width, height }, isMobile: true, hasTouch: true });
    test.beforeEach(({ page }) => boot(page));

    test('Back closes the topmost layer only', async ({ page }) => {
      const url = page.url();
      await tab(page, 'Watchlist').tap();
      await expect(sheet(page)).toBeVisible();
      await page.getByRole('button', { name: 'Add symbol' }).tap();
      const dialog = page.getByRole('dialog');
      await expect(dialog).toBeVisible();
      await expect.poll(() => depth(page)).toBe(2);

      await back(page);
      await expect(dialog).toBeHidden();
      await expect(sheet(page)).toBeVisible();
      await back(page);
      await expect(sheet(page)).toBeHidden();
      await expect.poll(() => depth(page)).toBe(0);
      expect(page.url()).toBe(url);
    });

    test('closing by other means leaves no entry behind', async ({ page }) => {
      await tab(page, 'Watchlist').tap();
      await expect.poll(() => depth(page)).toBe(1);
      await page.getByRole('button', { name: 'Collapse panel' }).tap();
      await expect.poll(() => depth(page)).toBe(0);

      // A menu replaced by a dialog, then Escape.
      await topMore(page).tap();
      await expect.poll(() => depth(page)).toBe(1);
      await page.getByRole('menuitem', { name: 'Settings' }).tap();
      await expect(page.getByRole('dialog')).toBeVisible();
      await expect.poll(() => depth(page)).toBe(1);
      await page.keyboard.press('Escape');
      await expect(page.getByRole('dialog')).toBeHidden();
      await expect.poll(() => depth(page)).toBe(0);
    });

    test('a reload with a sheet open starts clean', async ({ page }) => {
      await tab(page, 'Watchlist').tap();
      await expect.poll(() => depth(page)).toBe(1);
      await page.reload();
      await expect(page.getByRole('tablist', { name: 'Panels' })).toBeVisible();
      await expect.poll(() => depth(page)).toBe(0);
      await expect(sheet(page)).toBeHidden();
    });

    test('swiping the header down closes a sheet, scrolling its content does not', async ({
      page,
    }) => {
      await tab(page, 'Watchlist').tap();
      await expect(sheet(page)).toBeVisible();
      await page.waitForTimeout(250);
      // The list switcher fills the left of this header; the free space beside it is the handle.
      const head = await middle(page, '.nav-panel.sheet .wl-toolbar-spacer');
      const body = await middle(page, '.nav-panel.sheet .nav-body');
      await finger(page, body, [body[0], body[1] + 150]);
      await finger(page, head, [head[0], head[1] + 15], 120);
      await expect(sheet(page)).toBeVisible();
      await finger(page, head, [head[0], head[1] + 180]);
      await expect(sheet(page)).toBeHidden();

      await topMore(page).tap();
      await expect(menu(page)).toBeVisible();
      await page.waitForTimeout(250);
      const grab = await middle(page, '.io-sheet-grab');
      await finger(page, grab, [grab[0], grab[1] + 200]);
      await expect(menu(page)).toBeHidden();
    });

    test('a long-press menu ignores the finger that opened it', async ({ page }) => {
      await tab(page, 'Watchlist').tap();
      await page.waitForTimeout(250);
      await finger(
        page,
        await middle(page, '.nav-panel.sheet [data-testid="wl-row-AAPL"]'),
        undefined,
        470,
      );
      await expect(menu(page)).toBeVisible();
      await page.waitForTimeout(200);
      await expect(menu(page)).toBeVisible();
      await back(page);
      await expect(menu(page)).toBeHidden();
      await expect(sheet(page)).toBeVisible();
    });

    test('picking a symbol in a sheet closes it', async ({ page }) => {
      await tab(page, 'Watchlist').tap();
      await page.getByRole('button', { name: 'Add symbol' }).tap();
      const input = page.getByLabel('Search symbols');
      await input.fill('MSFT');
      await expect(
        page.getByRole('listbox').getByText('MSFT', { exact: true }).first(),
      ).toBeVisible();
      await input.press('Enter');
      await expect(input).toHaveValue('');
      await page.keyboard.press('Escape');
      await expect(page.getByRole('dialog')).toBeHidden();
      await expect(sheet(page)).toBeVisible();
      await sheet(page).locator('[data-testid="wl-row-MSFT"]').tap();
      await expect(sheet(page)).toBeHidden();
      await expect(page.locator('.sh-symbol')).toHaveText('MSFT');
    });

    test('small controls have 40px targets and nothing overflows', async ({ page }) => {
      await noOverflow(page);
      for (const s of ['.sc-close', '.ind-legend-open', '.ind-legend-more'])
        await expectTarget(page, s);
      await page.getByRole('button', { name: 'Drawing tools', exact: true }).tap();
      await expectTarget(page, '.tool-rail .lt-arrow >> nth=1');
      // The strip stays on the left, clear of the price axis.
      const rail = await page.locator('.app-rail').boundingBox();
      expect(rail!.x + rail!.width).toBeLessThan(width / 2);
      await noOverflow(page);
      await page.getByRole('button', { name: 'Lines tools' }).tap();
      await expect(page.getByRole('menu', { name: 'Lines' })).toBeVisible();
      await back(page);
      await expect(page.getByRole('menu', { name: 'Lines' })).toBeHidden();
    });
  });
}

test.describe('tab bar', () => {
  test.use({ viewport: { width: 360, height: 740 }, isMobile: true, hasTouch: true });
  test.beforeEach(({ page }) => boot(page));

  test('shows what fits plus More with every section', async ({ page }) => {
    const tabs = await page
      .locator('.nav-rail [role="tab"]')
      .evaluateAll((els) => els.map((el) => el.getAttribute('data-panel')));
    expect(tabs.slice(0, 3)).toEqual(['watchlist', 'alerts', 'portfolio']);
    expect(await page.locator('.nav-rail').evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(
      0,
    );
    const more = page.getByRole('button', { name: 'More sections' });
    await more.tap();
    await expect(page.getByRole('menuitem', { name: 'Screener' })).toBeVisible();
    await page.getByRole('menuitem', { name: 'Notes' }).tap();
    await expect(sheet(page)).toBeVisible();
    await expect(more).toHaveClass(/active/);
    await noOverflow(page);

    // A screen is a layer too.
    await more.tap();
    await page.getByRole('menuitem', { name: 'Screener' }).tap();
    await expect(page.locator('.app.has-screen')).toBeVisible();
    await expect.poll(() => depth(page)).toBe(2);
    await back(page);
    await expect(page.locator('.app.has-screen')).toHaveCount(0);
    await expect(sheet(page)).toBeVisible();
  });
});

test.describe('landscape shell', () => {
  test.use({ viewport: { width: 844, height: 390 }, isMobile: true, hasTouch: true });
  test.beforeEach(({ page }) => boot(page));

  test('gives the chart the height and opens sheets at the side', async ({ page }) => {
    const chart = await page.getByRole('img', { name: /^Chart: / }).boundingBox();
    expect(chart!.height).toBeGreaterThan(250);
    await tab(page, 'Watchlist').tap();
    await page.waitForTimeout(250);
    const box = await sheet(page).boundingBox();
    expect(box!.x).toBeGreaterThan(300);
    expect(box!.height).toBeGreaterThan(300);
  });
});

test.describe('refused close', () => {
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  test.beforeEach(({ page }) => boot(page));

  test('Back on a dirty script editor asks and stays in the app', async ({ page }) => {
    const url = page.url();
    await page.getByRole('button', { name: 'Indicators', exact: true }).tap();
    await page.locator('.dlg-side-item', { hasText: 'Custom' }).tap();
    await page.getByRole('button', { name: 'New script' }).tap();
    const editor = page.getByRole('dialog', { name: 'Script editor' });
    await editor.locator('textarea').fill('plot(close)');
    await expect.poll(() => depth(page)).toBe(1);
    const discard = page.getByRole('button', { name: 'Discard' });

    await back(page);
    await expect(discard).toBeVisible();
    await back(page); // Back on the confirm keeps editing.
    await expect(discard).toBeHidden();
    await expect.poll(() => depth(page)).toBe(1);
    await back(page);
    await expect(discard).toBeVisible();
    await page.getByRole('button', { name: 'Cancel' }).tap();
    await expect(editor).toBeVisible();
    await back(page);
    await discard.tap();
    await expect(editor).toBeHidden();
    await expect.poll(() => depth(page)).toBe(0);
    expect(page.url()).toBe(url);
  });
});
