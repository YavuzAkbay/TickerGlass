import type { Page } from '@playwright/test';
import { expect, pickTool, test } from './fixtures';

declare global {
  interface Window {
    chart: import('@tickerglass/engine').Chart;
  }
}

const drawings = (page: Page) => page.evaluate(() => window.chart.getDrawings());

async function waitForChart(page: Page) {
  await page.waitForFunction(() => window.chart?.store.length > 0);
}

test('draw a trend line, restyle, drag, undo, persist across reload, delete', async ({ page }) => {
  // Start without stored drawings, but keep them across the reload below.
  await page.addInitScript(() => {
    if (sessionStorage.getItem('drw-e2e')) return;
    sessionStorage.setItem('drw-e2e', '1');
    localStorage.removeItem('tickerglass-drawings');
    localStorage.removeItem('tickerglass-drawing-templates');
  });
  await page.goto('/?feed=synthetic');
  await waitForChart(page);

  // Pick the tool and draw with two clicks.
  await pickTool(page, 'Lines', 'Trend line');
  expect(await page.evaluate(() => window.chart.getActiveTool())).toBe('trend-line');
  await page.mouse.click(500, 300);
  await page.mouse.click(800, 420);
  await expect.poll(async () => (await drawings(page)).length).toBe(1);
  // Back to the cursor after one drawing.
  expect(await page.evaluate(() => window.chart.getActiveTool())).toBeNull();

  // Select it by clicking the line; the floating toolbar appears.
  await page.keyboard.press('Escape'); // clears the selection
  await expect.poll(() => page.evaluate(() => window.chart.getSelection().length)).toBe(0);
  await page.mouse.click(650, 360);
  await expect.poll(() => page.evaluate(() => window.chart.getSelection().length)).toBe(1);
  const toolbar = page.getByRole('toolbar', { name: 'Drawing toolbar' });
  await expect(toolbar).toBeVisible();

  // Change the colour from the floating toolbar.
  await toolbar.getByRole('button', { name: /^Line color/ }).click();
  await page.getByRole('option', { name: '#DE6A4F' }).click();
  await page.keyboard.press('Escape');
  await expect.poll(async () => (await drawings(page))[0]!.style.lineColor).toBe('#de6a4f');
  const placed = (await drawings(page))[0]!.points;

  // Drag the line up.
  await page.mouse.move(650, 360);
  await page.mouse.down();
  await page.mouse.move(650, 300, { steps: 6 });
  await page.mouse.move(650, 260, { steps: 6 });
  await page.mouse.up();
  await expect
    .poll(async () => (await drawings(page))[0]!.points[0]!.price)
    .toBeGreaterThan(placed[0]!.price);

  // Undo the drag (colour change stays).
  await page.keyboard.press('ControlOrMeta+z');
  await expect.poll(async () => (await drawings(page))[0]!.points).toEqual(placed);
  expect((await drawings(page))[0]!.style.lineColor).toBe('#de6a4f');

  // Reload: the drawing comes back from localStorage.
  await page.reload();
  await waitForChart(page);
  await expect.poll(async () => (await drawings(page)).length).toBe(1);
  const restored = (await drawings(page))[0]!;
  expect(restored.type).toBe('trend-line');
  expect(restored.style.lineColor).toBe('#de6a4f');
  expect(restored.points).toEqual(placed);

  // Select and delete with the keyboard.
  await page.mouse.click(650, 360);
  await expect.poll(() => page.evaluate(() => window.chart.getSelection().length)).toBe(1);
  await page.keyboard.press('Delete');
  await expect.poll(async () => (await drawings(page)).length).toBe(0);
  await expect(toolbar).toHaveCount(0);
});

test('object tree lists drawings and indicators without crashing', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (err) => errors.push(err.message));
  await page.addInitScript(() => {
    localStorage.removeItem('tickerglass-drawings');
    localStorage.removeItem('tickerglass-indicators');
  });
  await page.goto('/?feed=synthetic');
  await waitForChart(page);

  // An indicator in its own pane (RSI if registered, otherwise SMA on main).
  await page.getByRole('button', { name: 'Indicators', exact: false }).first().click();
  const search = page.getByLabel('Search indicators');
  await search.fill('Relative Strength Index');
  if ((await page.locator('.ind-row').count()) === 0) await search.fill('Simple Moving Average');
  await expect(page.locator('.ind-row').first()).toBeVisible();
  await search.press('Enter');
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  // New charts also show the default Volume indicator.
  await expect.poll(() => page.evaluate(() => window.chart.getStudies().length)).toBe(2);
  const study = await page.evaluate(() => window.chart.getStudies().at(-1)!.title);

  // A drawing.
  await pickTool(page, 'Lines', 'Trend line');
  await page.mouse.click(500, 250);
  await page.mouse.click(700, 300);
  await expect.poll(async () => (await drawings(page)).length).toBe(1);

  // Open the Object tree panel: one row per drawing and the study's series.
  await page.getByRole('tab', { name: 'Layers' }).click();
  const tree = page.getByRole('tree', { name: 'Layers' });
  await expect(tree).toBeVisible();
  await expect(tree.getByRole('treeitem', { name: 'Trend line' })).toHaveCount(1);
  await expect(tree.getByText(study, { exact: false }).first()).toBeVisible();
  await expect(tree.getByRole('treeitem', { name: 'Main pane' })).toBeVisible();

  // The tree follows store changes (remove from the row) and keeps working.
  await tree.getByRole('button', { name: 'Remove Trend line' }).click();
  await expect.poll(async () => (await drawings(page)).length).toBe(0);
  await expect(tree.getByText('No drawings')).toBeVisible();
  expect(errors).toEqual([]);
});

test('inspector edits the selected drawing, closes on Escape, and shows symbol details', async ({
  page,
}) => {
  await page.addInitScript(() => {
    if (sessionStorage.getItem('drw-e2e')) return;
    sessionStorage.setItem('drw-e2e', '1');
    localStorage.removeItem('tickerglass-drawings');
  });
  await page.goto('/?feed=synthetic');
  await waitForChart(page);
  const inspector = page.getByRole('complementary', { name: 'Inspector' });
  await expect(inspector).toHaveCount(0);

  await pickTool(page, 'Lines', 'Trend line');
  await page.mouse.click(500, 300);
  await page.mouse.click(800, 420);
  await expect.poll(async () => (await drawings(page)).length).toBe(1);
  await page.keyboard.press('Escape');
  await page.mouse.click(650, 360);
  await expect.poll(() => page.evaluate(() => window.chart.getSelection().length)).toBe(1);

  const widthBefore = await page.evaluate(() => window.chart.root.getBoundingClientRect().width);
  await page
    .getByRole('toolbar', { name: 'Drawing toolbar' })
    .getByRole('button', { name: 'Settings', exact: true })
    .click();
  await expect(inspector).toBeVisible();
  // Settings float over the chart: it keeps its width, and the card drags by its title bar.
  expect(await page.evaluate(() => window.chart.root.getBoundingClientRect().width)).toBe(
    widthBefore,
  );
  const cardBefore = (await inspector.boundingBox())!;
  await page.mouse.move(cardBefore.x + 150, cardBefore.y + 20);
  await page.mouse.down();
  await page.mouse.move(cardBefore.x + 250, cardBefore.y + 50, { steps: 4 });
  await page.mouse.up();
  const cardAfter = (await inspector.boundingBox())!;
  expect(Math.round(cardAfter.x - cardBefore.x)).toBe(100);

  await inspector
    .getByRole('button', { name: /^Line:/ })
    .first()
    .click();
  await page.getByRole('option', { name: '#DE6A4F' }).click();
  await expect.poll(async () => (await drawings(page))[0]!.style.lineColor).toBe('#de6a4f');

  // Escape closes the picker first, then the Inspector; the drawing stays.
  await page.keyboard.press('Escape');
  await inspector.getByRole('combobox').first().focus();
  await page.keyboard.press('Escape');
  await expect(inspector).toHaveCount(0);
  await expect
    .poll(() => page.evaluate(() => window.chart.root.getBoundingClientRect().width))
    .toBe(widthBefore);
  expect((await drawings(page)).length).toBe(1);

  // The symbol in the header opens the symbol details.
  await page.getByRole('button', { name: /^Open details for/ }).click();
  await expect(inspector).toBeVisible();
  await expect(inspector.getByRole('heading', { name: 'Symbol details' })).toBeVisible();
  await inspector.getByRole('button', { name: 'Close inspector' }).click();
  await expect(inspector).toHaveCount(0);
});

test('inspector moves focus in, restores it, closes on symbol change, and leaves one hairline', async ({
  page,
}) => {
  await page.addInitScript(() => {
    if (sessionStorage.getItem('drw-e2e')) return;
    sessionStorage.setItem('drw-e2e', '1');
    localStorage.removeItem('tickerglass-drawings');
  });
  await page.goto('/?feed=synthetic');
  await waitForChart(page);
  const inspector = page.getByRole('complementary', { name: 'Inspector' });
  // The navigator docks on the right edge; the drawing dock floats over the chart.
  const gapBetweenChartAndNavigator = () =>
    page.evaluate(() => {
      const c = document.querySelector('.center')!.getBoundingClientRect();
      const n = document.querySelector('.navigator')!.getBoundingClientRect();
      return n.left - c.right;
    });
  // No Inspector: a single 1px hairline between the chart and the navigator.
  expect(await gapBetweenChartAndNavigator()).toBe(1);

  // Focus moves in on open and returns to the opener on close.
  const symbolButton = page.getByRole('button', { name: /^Open details for/ });
  await symbolButton.focus();
  await page.keyboard.press('Enter');
  await expect(inspector).toBeVisible();
  await expect(inspector.getByRole('heading', { name: 'Symbol details' })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(inspector).toHaveCount(0);
  await expect(symbolButton).toBeFocused();

  // With the Inspector: still one hairline on each side.
  await symbolButton.click();
  await expect(inspector).toBeVisible();
  const box = await inspector.boundingBox();
  const nav = await page.locator('.navigator').boundingBox();
  expect(Math.round(nav!.x - (box!.x + box!.width))).toBe(1);
  await inspector.getByRole('button', { name: 'Close inspector' }).click();

  // A drawing's properties close when the symbol changes.
  await pickTool(page, 'Lines', 'Trend line');
  await page.mouse.click(500, 300);
  await page.mouse.click(800, 420);
  await expect.poll(async () => (await drawings(page)).length).toBe(1);
  await page.keyboard.press('Escape');
  await page.mouse.click(650, 360);
  await page
    .getByRole('toolbar', { name: 'Drawing toolbar' })
    .getByRole('button', { name: 'Settings', exact: true })
    .click();
  await expect(inspector).toBeVisible();
  await page.getByRole('button', { name: /^Symbol search/ }).click();
  const input = page.getByLabel('Search symbols');
  await input.fill('MSFT');
  await input.press('Enter');
  await expect.poll(() => page.evaluate(() => window.chart.getState().symbol)).toBe('MSFT');
  await expect(inspector).toHaveCount(0);
});
