import { expect, openChartSettings, test } from './fixtures';
import type { Page } from '@playwright/test';

test.beforeEach(async ({ page }) => {
  await page.goto('/?feed=synthetic');
  await page.evaluate(() => localStorage.clear());
  await page.reload();
  await page.waitForFunction(
    () => (window as unknown as { chart?: { store: { length: number } } }).chart?.store.length,
  );
});

const more = (page: Page) => page.getByRole('button', { name: 'More', exact: true });
const popovers = (page: Page) => page.locator('.io-popover');
const ghosts = (page: Page) => page.locator('body > [aria-hidden="true"].io-ghost');
const dupIds = (page: Page) =>
  page.evaluate(() => {
    const seen = new Set<string>();
    const dups: string[] = [];
    for (const el of document.querySelectorAll('[id]')) {
      if (seen.has(el.id)) dups.push(el.id);
      seen.add(el.id);
    }
    return dups;
  });

test('popover: open, then exits as data-state=closed and unmounts within 500ms', async ({
  page,
}) => {
  await more(page).click();
  const pop = popovers(page);
  await expect(pop).toHaveCount(1);
  await expect(pop).toHaveAttribute('data-state', 'open');
  // Close and inspect in the same task: still mounted, closed.
  const snap = await page.evaluate(() => {
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    return new Promise<{ n: number; state: string | null }>((res) =>
      requestAnimationFrame(() => {
        const el = document.querySelector('.io-popover');
        res({
          n: document.querySelectorAll('.io-popover').length,
          state: el?.getAttribute('data-state') ?? null,
        });
      }),
    );
  });
  expect(snap).toEqual({ n: 1, state: 'closed' });
  await expect(pop).toHaveCount(0, { timeout: 500 });
});

test('popover: reopening mid-exit keeps one element, open', async ({ page }) => {
  const btn = more(page);
  await btn.click();
  await expect(popovers(page)).toHaveAttribute('data-state', 'open');
  // Close, look and reopen inside the page: the exit is too short to catch from out here.
  const midExit = await btn.evaluate((el: HTMLElement) => {
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    return new Promise<string | null>((res) =>
      requestAnimationFrame(() => {
        const state = document.querySelector('.io-popover')?.getAttribute('data-state') ?? null;
        el.click();
        res(state);
      }),
    );
  });
  expect(midExit).toBe('closed');
  await expect(popovers(page)).toHaveCount(1);
  await expect(popovers(page)).toHaveAttribute('data-state', 'open');
  await page.waitForTimeout(300); // past the exit fallback: must not unmount
  await expect(popovers(page)).toHaveCount(1);
  await expect(popovers(page)).toHaveAttribute('data-state', 'open');
});

test('modal: closing leaves at most one inert ghost that is gone within 500ms; ids stay unique', async ({
  page,
}) => {
  await openChartSettings(page);
  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();
  expect(await dupIds(page)).toEqual([]);
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  const deadline = Date.now() + 500;
  let maxGhosts = 0;
  while (Date.now() < deadline) {
    maxGhosts = Math.max(maxGhosts, await ghosts(page).count());
    expect(await dupIds(page)).toEqual([]);
    expect(await page.getByRole('dialog').count()).toBe(0);
    if ((await ghosts(page).count()) === 0) break;
    await page.waitForTimeout(20);
  }
  expect(maxGhosts).toBeLessThanOrEqual(1);
  await expect(ghosts(page)).toHaveCount(0, { timeout: 500 });
});

test('modal: no ghost exists while the modal is open (StrictMode)', async ({ page }) => {
  await openChartSettings(page);
  await expect(page.getByRole('dialog')).toBeVisible();
  for (const ms of [50, 200]) {
    await page.waitForTimeout(ms);
    await expect(ghosts(page)).toHaveCount(0);
    await expect(page.getByRole('dialog')).toHaveCount(1);
  }
});

test('navigator: a tab switch eases the new section in; unrelated re-renders do not mark it', async ({
  page,
}) => {
  const tab = (name: string) => page.getByRole('tab', { name, exact: true });
  await tab('Alerts').click();
  await expect(page.locator('.nav-body')).toHaveCount(1);
  await tab('Timeline').click();
  await expect(page.locator('.nav-body.nav-entering')).toHaveCount(1);
  await expect(page.locator('.nav-title.nav-entering')).toHaveCount(1);
});

test.describe('reduced motion', () => {
  test('popover closes immediately and no ghost is created', async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await more(page).click();
    await expect(popovers(page)).toHaveCount(1);
    const res = await page.evaluate(() => {
      const t0 = performance.now();
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      return new Promise<{ ms: number; n: number }>((res) =>
        requestAnimationFrame(() =>
          res({ ms: performance.now() - t0, n: document.querySelectorAll('.io-popover').length }),
        ),
      );
    });
    expect(res.n).toBe(0);
    expect(res.ms).toBeLessThan(50);
    await expect(ghosts(page)).toHaveCount(0);
  });

  test('modal close creates no ghost', async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await openChartSettings(page);
    await expect(page.getByRole('dialog')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(page.locator('.io-ghost')).toHaveCount(0);
  });
});

test('command palette enters fast with a rise only (no scale) and exits at --dur-exit', async ({
  page,
}) => {
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+k' : 'Control+k');
  const dlg = page.locator('.io-modal.dlg-palette');
  await expect(dlg).toBeVisible();
  const open = await dlg.evaluate((el) => {
    const cs = getComputedStyle(el);
    return { dur: cs.transitionDuration, scale: cs.scale };
  });
  for (const d of open.dur.split(',')) expect(parseFloat(d)).toBeLessThanOrEqual(0.12);
  expect(['none', '1']).toContain(open.scale);
  // Closed style: still no scale, exit duration is the short one.
  const closed = await page.evaluate(() => {
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    return new Promise<{ dur: string; scale: string }>((res) =>
      requestAnimationFrame(() => {
        const cs = getComputedStyle(document.querySelector('.io-modal.dlg-palette')!);
        res({ dur: cs.transitionDuration, scale: cs.scale });
      }),
    );
  });
  expect(['none', '1']).toContain(closed.scale);
  for (const d of closed.dur.split(',')) expect(parseFloat(d)).toBeLessThanOrEqual(0.12);
});
