/** Order flow on the chart: delta, CVD, footprint and depth, against a mocked server. */
import type { Page } from '@playwright/test';
import { expect, test } from './fixtures';
import { mockMarket, mockOrderFlow } from './market';

type Win = {
  chart: {
    store: { length: number; time: Float64Array };
    footprint: { step: number; bars: Map<number, unknown[]> } | null;
    setVisibleLogicalRange(from: number, to: number): void;
    getVisibleTimeRange(): { from: number; to: number } | null;
  };
};

async function boot(page: Page, symbol = 'BTC-USD') {
  await mockMarket(page);
  await page.goto('/?feed=synthetic');
  await page.waitForFunction(() => (window as unknown as Win).chart?.store.length);
  await page.locator('.chart-area').click();
  await page.keyboard.type(symbol[0]!.toLowerCase());
  const input = page.getByRole('dialog').locator('input').first();
  await input.fill(symbol);
  await input.press('Enter');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await page.waitForFunction(() => (window as unknown as Win).chart.store.length);
}

async function add(page: Page, name: string) {
  await page.keyboard.press('/');
  const dialog = page.getByRole('dialog');
  await dialog.locator('input').first().fill(name);
  await dialog.getByRole('option', { name }).first().click();
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
}

/** Show the newest `bars` bars. */
const zoom = (page: Page, bars: number) =>
  page.evaluate((n) => {
    const { chart } = window as unknown as Win;
    chart.setVisibleLogicalRange(chart.store.length - n, chart.store.length + 1);
  }, bars);

const row = (page: Page, name: string) =>
  page.locator('.ind-legend-row').filter({ has: page.getByText(name, { exact: true }) });

test('volume delta and CVD follow the history and the socket', async ({ page }) => {
  const flow = await mockOrderFlow(page);
  const asked: URL[] = [];
  page.on('request', (r) => {
    const url = new URL(r.url());
    if (url.pathname === '/api/orderflow/bars') asked.push(url);
  });
  await boot(page);
  await add(page, 'Volume Delta');
  await add(page, 'Cumulative Volume Delta');
  const delta = row(page, 'Delta').locator('.ind-legend-value').first();
  await expect(delta).toHaveText(/\d/);
  await expect(row(page, 'CVD').locator('.ind-legend-value').first()).toHaveText(/\d/);
  // Shared by both: nothing is asked twice. One request reads a year, so older daily bars page.
  expect(asked.filter((u) => !u.searchParams.has('to'))).toHaveLength(1);
  expect(new Set(asked.map((u) => u.search)).size).toBe(asked.length);
  expect(flow.frames.filter((f) => f.op === 'subscribe')).toHaveLength(1);
  const before = await delta.textContent();
  const t = await page.evaluate(() => {
    const { store } = (window as unknown as Win).chart;
    return store.time[store.length - 1]!;
  });
  const frame = (buy: number) => ({
    type: 'bars',
    symbol: 'BTC-USD',
    t,
    buy: { binance: buy },
    sell: { binance: 0 },
    step: 0,
    levels: [],
  });
  flow.push(frame(1));
  flow.push(frame(5001));
  await expect(delta).not.toHaveText(before!);
  await expect(delta).toHaveText(/K/);
});

test('footprint: levels for the bars in view, at every zoom', async ({ page }) => {
  const flow = await mockOrderFlow(page);
  await boot(page);
  // Price rows come for 7 days a request: hourly bars fit many in that.
  await page.getByRole('button', { name: '1h', exact: true }).first().click();
  await add(page, 'Footprint');
  const footprint = () =>
    page.evaluate(() => (window as unknown as Win).chart.footprint?.bars.size ?? 0);
  await expect.poll(footprint).toBeGreaterThan(20);
  for (const bars of [12, 45, 300]) {
    await zoom(page, bars);
    await expect.poll(footprint).toBeGreaterThan(20);
  }
  // Older than the saved price levels: the legend says where they begin.
  await zoom(page, 700);
  await expect(row(page, 'Footprint')).toContainText('Price levels from');
  expect(flow.calls.filter((c) => c === 'GET /bars').length).toBeLessThan(8);
  await row(page, 'Footprint').hover();
  await row(page, 'Footprint').getByRole('button', { name: 'Remove' }).click();
  await expect.poll(footprint).toBe(0);
});

test('a stock without a source says so on the indicator', async ({ page }) => {
  await mockOrderFlow(page, { none: 'no_source' });
  await boot(page, 'AAPL');
  await add(page, 'Volume Delta');
  await expect(row(page, 'Delta')).toContainText('No Level 2 source');
});

test('depth on chart is off until asked for, and clears with the connection', async ({ page }) => {
  const flow = await mockOrderFlow(page, { atChart: true });
  await boot(page);
  expect(flow.frames).toHaveLength(0);
  const toggle = async () => {
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+k' : 'Control+k');
    await page.getByRole('dialog').locator('input').first().fill('Depth on chart');
    await page.getByRole('option', { name: /Depth on chart/ }).click();
  };
  await toggle();
  await expect.poll(() => flow.frames.at(-1)).toMatchObject({ channels: ['book'], levels: 200 });
  /** Pixels drawn on the depth layer of the price pane. */
  const painted = () =>
    page.evaluate(() => {
      // The price pane has the grid and the depth layer at the same height; depth is the second.
      const c = [...document.querySelectorAll<HTMLCanvasElement>('.chart-host .io-pane canvas')]
        .filter((x) => x.style.zIndex === '1')
        .at(1)!;
      const { data } = c.getContext('2d')!.getImageData(0, 0, c.width, c.height);
      let n = 0;
      for (let k = 3; k < data.length; k += 4) if (data[k]) n++;
      return n;
    });
  await expect.poll(painted).toBeGreaterThan(100);
  flow.close();
  await expect.poll(painted).toBe(0);
  flow.reopen();
  await expect.poll(painted, { timeout: 15_000 }).toBeGreaterThan(100);
  await toggle();
  await expect.poll(painted).toBe(0);
});
