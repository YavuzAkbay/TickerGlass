import { expect, test } from './fixtures';

const shell = async (page: import('@playwright/test').Page) => {
  await page.goto('/?feed=synthetic');
  await page.waitForFunction(() => window.chart?.store.length > 0);
};

test('Indicators beside the search box opens the picker and counts what is on the chart', async ({
  page,
}) => {
  await page.addInitScript(() => localStorage.removeItem('tickerglass-indicators'));
  await shell(page);
  const count = page.locator('.tb-ind-count');
  await expect(count).toHaveText('1'); // the default Volume

  await page.locator('.tb-deck').getByRole('button', { name: 'Indicators', exact: true }).click();
  const search = page.getByLabel('Search indicators');
  await expect(search).toBeFocused();
  await search.fill('Relative Strength Index');
  await search.press('Enter');
  await expect(count).toHaveText('2');
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
});

test('the deck stays usable in narrow windows', async ({ page }) => {
  await shell(page);
  for (const width of [1600, 1100, 900, 800]) {
    await page.setViewportSize({ width, height: 800 });
    await expect(page.locator('.top-bar')).not.toHaveClass(/tb-overflow/);
    const fits = await page.evaluate(() => {
      const deck = document.querySelector('.tb-deck')!;
      const box = deck.getBoundingClientRect();
      const [l, r] = [...document.querySelectorAll('.top-bar .tb-group')].map((g) =>
        g.getBoundingClientRect(),
      );
      return deck.scrollWidth <= deck.clientWidth && l!.right <= box.left && r!.left >= box.right;
    });
    expect(fits, `${width}px`).toBe(true);
  }
});
