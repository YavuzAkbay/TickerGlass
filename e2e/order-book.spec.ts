/** The order book section and its settings, against a mocked `/ws/flow`. */
import type { Page } from '@playwright/test';
import { expect, openChartSettings, test } from './fixtures';
import { mockMarket, mockOrderFlow } from './market';

async function boot(page: Page) {
  await mockMarket(page);
  await page.goto('/?feed=synthetic');
  await page.waitForFunction(
    () => (window as unknown as { chart?: { store: { length: number } } }).chart?.store.length,
  );
  await page.locator('.chart-area').click();
  await page.keyboard.type('b');
  const input = page.getByRole('dialog').locator('input').first();
  await input.fill('BTC-USD');
  await input.press('Enter');
  await expect(page.getByRole('dialog')).toHaveCount(0);
}

const openPanel = async (page: Page) => {
  await page.locator('#nav-tab-orderFlow').click();
  await expect(page.getByTestId('nav-head-symbol')).toContainText('BTC-USD');
  return page.getByTestId('of-panel');
};

test('book, trades and exchanges', async ({ page }) => {
  const flow = await mockOrderFlow(page);
  await boot(page);
  const panel = await openPanel(page);

  await expect(panel.getByTestId('of-best-bid')).toContainText('63,999.99');
  await expect(panel.getByTestId('of-best-ask')).toContainText('Coinbase');
  await expect(panel.getByTestId('of-spread')).toHaveText('Spread 0.01 on Binance');
  await expect(panel.getByTestId('of-converted')).toContainText('USDT');
  await expect(panel.getByTestId('of-overlap')).toBeVisible();
  await expect(panel.getByTestId('of-venues')).toHaveText('6 exchanges');
  // The docked header keeps the section name whole: the price stays, the change gives way.
  const head = page.getByTestId('nav-head-symbol');
  await expect(head.locator('.nav-head-price')).toBeVisible();
  await expect(head.locator('.nav-head-price ~ .rs-num')).toBeHidden();
  expect(flow.frames[0]).toMatchObject({
    op: 'subscribe',
    channels: ['book', 'trades'],
    step: null,
  });

  // The middle line stays put whatever arrives.
  const mid = panel.locator('.of-mid');
  // Measured from the panel, which slides in when the section opens.
  const offset = async () => (await mid.boundingBox())!.y - (await panel.boundingBox())!.y;
  const before = await offset();
  flow.drop('kraken');
  await expect(panel.getByTestId('of-dropped')).toHaveText(
    'Kraken is offline. Totals use 5 of 6 exchanges.',
  );
  flow.drop();
  await expect(panel.getByTestId('of-dropped')).toHaveCount(0);
  expect(Math.abs((await offset()) - before)).toBeLessThan(1);
  // Every row drawn is on screen: the ladder is never cut off.
  const last = await panel.getByTestId('of-bids').locator('.of-row').last().boundingBox();
  const fill = await panel.locator('.of-fill').boundingBox();
  expect(last!.y + last!.height).toBeLessThanOrEqual(fill!.y + fill!.height + 0.5);

  await panel.getByTestId('of-step').click();
  await page.getByTestId('of-step-100').click();
  await expect.poll(() => flow.frames.at(-1)).toMatchObject({ op: 'subscribe', step: 100 });
  await page.keyboard.press('Escape');

  await panel.getByTestId('of-venues').click();
  await expect(page.getByTestId('of-venue-binance')).toContainText('41%');
  await page.keyboard.press('Escape');

  await panel.getByTestId('of-view-trades').click();
  const tape = panel.getByTestId('of-tape');
  await expect(tape.getByRole('row')).toHaveCount(61);
  await panel.getByTestId('of-min').click();
  await page.getByRole('radio', { name: '≥ 0.2 BTC' }).click();
  await expect(tape.getByRole('row')).toHaveCount(7);
});

test('a lost connection hides old sizes and comes back', async ({ page }) => {
  const flow = await mockOrderFlow(page);
  await boot(page);
  const panel = await openPanel(page);
  await expect(panel.getByTestId('of-ladder')).toBeVisible();
  flow.close();
  await expect(panel.getByTestId('of-disconnected')).toBeVisible();
  await expect(panel.getByTestId('of-ladder')).toHaveCount(0);
  flow.reopen();
  await expect(panel.getByTestId('of-ladder')).toBeVisible({ timeout: 15_000 });
});

test('a stock without a source leads to the Level 2 settings', async ({ page }) => {
  await mockOrderFlow(page, { none: 'no_source' });
  await boot(page);
  const panel = await openPanel(page);
  await panel.getByTestId('of-connect').click();
  await expect(page.getByRole('tab', { name: 'Level 2' })).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByTestId('of-settings')).toBeVisible();
});

test('Level 2 settings save exchanges, a source and storage', async ({ page }) => {
  const flow = await mockOrderFlow(page);
  await boot(page);
  await openChartSettings(page);
  await page.getByRole('tab', { name: 'Data source' }).click();
  await page.getByRole('tab', { name: 'Level 2' }).click();
  const settings = page.getByTestId('of-settings');

  await settings.getByRole('switch', { name: 'Use Kraken' }).click();
  await expect.poll(() => flow.calls).toContain('PUT /settings {"venues":{"kraken":false}}');

  const schwab = settings.getByTestId('of-source-schwab');
  await expect(schwab).toContainText('Not yet tested with a live account');
  await schwab.getByRole('button', { name: /Schwab/ }).click();
  await expect(schwab).toContainText('Save your keys first');
  await schwab.getByLabel('App key', { exact: true }).fill('k-1');
  await schwab.getByLabel('App secret', { exact: true }).fill('s-1');
  await schwab.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(schwab.getByRole('link', { name: 'Open the login page' })).toBeVisible();
  await expect(schwab.getByLabel('App key', { exact: true })).toHaveValue('');
  await schwab.getByRole('button', { name: 'Test', exact: true }).click();
  await expect(schwab).toContainText('It works: AAPL answered.');
  await schwab.getByRole('button', { name: 'Use for stocks' }).click();
  await expect.poll(() => flow.calls).toContain('PUT /sources/active {"id":"schwab"}');
  await expect(schwab.getByRole('button', { name: 'Stop using' })).toBeVisible();
  await schwab.getByLabel('Address you landed on').fill('https://127.0.0.1/?code=1');
  await schwab.getByRole('button', { name: 'Finish login' }).click();
  await expect
    .poll(() => flow.calls)
    .toContain('POST /sources/schwab/login {"redirect":"https://127.0.0.1/?code=1"}');

  await settings.getByRole('combobox', { name: 'Space limit' }).selectOption('1024');
  await expect.poll(() => flow.calls).toContain('PUT /settings {"maxBytes":1073741824}');
  await settings.getByRole('button', { name: 'Delete saved trades' }).click();
  await page.getByRole('button', { name: 'Delete', exact: true }).click();
  await expect.poll(() => flow.calls).toContain('DELETE /history');
});

test('phone: the book fits the sheet', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 780 });
  await mockOrderFlow(page);
  await boot(page);
  const tab = page.locator('#nav-tab-orderFlow');
  if (await tab.isVisible()) await tab.click();
  else {
    await page.getByRole('button', { name: 'More sections' }).click();
    await page.getByRole('menuitem', { name: 'Order book' }).click();
  }
  const panel = page.getByTestId('of-panel');
  await expect(panel.getByTestId('of-ladder')).toBeVisible();
  const overflow = await panel.evaluate((el) => el.scrollWidth - el.clientWidth);
  expect(overflow).toBeLessThanOrEqual(0);
});

test('a symbol the server refuses comes back by itself', async ({ page }) => {
  const flow = await mockOrderFlow(page);
  await boot(page);
  const panel = await openPanel(page);
  await expect(panel.getByTestId('of-ladder')).toBeVisible();
  const asked = () => flow.frames.filter((f) => f.op === 'subscribe').length;
  const before = asked();
  flow.push({ type: 'error', code: 'too_many_active', message: 'full', symbol: 'BTC-USD' });
  await expect(panel.getByTestId('of-error')).toContainText('too many symbols');
  await expect(panel.getByTestId('of-ladder')).toHaveCount(0);
  // Asked again on its own, about 15 seconds later.
  await expect.poll(asked, { timeout: 25_000 }).toBeGreaterThan(before);
  await expect(panel.getByTestId('of-ladder')).toBeVisible();
});

test('replay shows no live order book', async ({ page }) => {
  await mockOrderFlow(page);
  await boot(page);
  const panel = await openPanel(page);
  await expect(panel.getByTestId('of-ladder')).toBeVisible();
  await page.keyboard.press('Shift+Alt+R');
  await expect(panel.getByTestId('of-replay')).toBeVisible();
  await expect(panel.getByTestId('of-best-bid')).toHaveCount(0);
  await page.keyboard.press('Shift+Alt+R');
  await expect(panel.getByTestId('of-ladder')).toBeVisible();
});

test('Interactive Brokers connects with its defaults and explains its switches', async ({
  page,
}) => {
  const flow = await mockOrderFlow(page, { marketClosed: true });
  await boot(page);
  await openChartSettings(page);
  await page.getByRole('tab', { name: 'Data source' }).click();
  await page.getByRole('tab', { name: 'Level 2' }).click();
  const ibkr = page.getByTestId('of-source-ibkr');
  await ibkr.getByRole('button', { name: /Interactive Brokers/ }).click();
  await expect(ibkr).toContainText('Logs out your other Interactive Brokers sessions.');
  await ibkr.getByRole('checkbox', { name: "Trust the gateway's self-signed certificate" }).check();
  await ibkr.getByRole('button', { name: 'Save', exact: true }).click();
  await expect
    .poll(() => flow.calls)
    .toContain(
      'PUT /sources/ibkr/config {"values":{"gateway":"https://localhost:5000","trust_self_signed":"true","take_over":"false"}}',
    );
  await expect(
    ibkr.getByRole('checkbox', { name: "Trust the gateway's self-signed certificate" }),
  ).toBeChecked();
  await ibkr.getByRole('button', { name: 'Test', exact: true }).click();
  await expect(ibkr.getByRole('status')).toHaveText(
    'Connected. The market is closed, so no order book was received yet.',
  );
});

test('a stopped stock source says why and leads to its settings', async ({ page }) => {
  const flow = await mockOrderFlow(page);
  await boot(page);
  const panel = await openPanel(page);
  await expect(panel.getByTestId('of-ladder')).toBeVisible();
  const reason =
    "The gateway's certificate is not trusted. If this is your own gateway, turn on trusting its certificate.";
  flow.push({
    type: 'status',
    symbol: 'BTC-USD',
    kind: 'stock',
    source: 'ibkr',
    capabilities: { depth: true, trades: false },
    venues: [
      {
        id: 'ibkr',
        name: 'Interactive Brokers',
        state: 'unavailable',
        pair: null,
        converted: false,
        reason,
      },
    ],
  });
  await expect(panel.getByTestId('of-none-live')).toContainText(
    'Interactive Brokers is not sending data',
  );
  await expect(panel.getByTestId('of-none-live')).toContainText(reason);
  await panel.getByTestId('of-fix').click();
  await expect(page.getByTestId('of-settings')).toBeVisible();
});
