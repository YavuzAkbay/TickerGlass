import { expect, test } from './fixtures';

declare global {
  interface Window {
    chart: import('@tickerglass/engine').Chart;
  }
}

test('add an indicator, edit its settings, hide and remove it', async ({ page }) => {
  // Start without persisted indicators (a new chart: the default Volume only).
  await page.addInitScript(() => localStorage.removeItem('tickerglass-indicators'));
  await page.goto('/?feed=synthetic');
  await page.waitForFunction(() => window.chart?.store.length > 0);

  await page.getByRole('button', { name: 'Indicators', exact: false }).first().click();
  const search = page.getByLabel('Search indicators');
  await expect(search).toBeVisible();

  // RSI if it is registered, otherwise SMA.
  await search.fill('Relative Strength Index');
  const rows = page.locator('.ind-row');
  let short = 'RSI';
  if ((await rows.count()) === 0) {
    await search.fill('Simple Moving Average');
    short = 'SMA';
  }
  await expect(rows.first()).toBeVisible();
  await search.press('Enter');
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);

  const row = page.locator('.ind-legend-row', { hasText: short });
  await expect(row).toHaveCount(1);
  // Values arrive from the worker.
  await expect(row.locator('.ind-legend-value').first()).toHaveText(/\d/);
  const study = () =>
    page.evaluate(() => window.chart.getStudies().find((s) => s.id !== 'volume_default'));
  expect(await page.evaluate(() => window.chart.getStudies().length)).toBe(2);

  // Settings: change the length.
  await row.hover();
  await row.getByRole('button', { name: 'Settings' }).click();
  const length = page.locator('#ind-in-length');
  await length.fill('21');
  await expect(row.locator('.ind-legend-inputs')).toContainText('21'); // live preview
  await page.getByRole('button', { name: 'Done' }).click();
  await expect(page.getByRole('complementary', { name: 'Inspector' })).toHaveCount(0);
  await expect(row.locator('.ind-legend-inputs')).toContainText('21');
  expect((await study())!.title).toContain('21');

  // Revert drops the edits made since the panel opened; one undo step per session.
  await row.hover();
  await row.getByRole('button', { name: 'Settings' }).click();
  await length.fill('30');
  await expect(row.locator('.ind-legend-inputs')).toContainText('30');
  await page.getByRole('button', { name: 'Revert' }).click();
  await expect(row.locator('.ind-legend-inputs')).toContainText('21');
  await page.getByRole('button', { name: 'Close inspector' }).click();
  expect((await study())!.title).toContain('21');

  // Hide.
  await row.hover();
  await row.getByRole('button', { name: 'Hide' }).click();
  await expect(row).toHaveClass(/\boff\b/);
  expect((await study())!.visible).toBe(false);

  // Remove.
  await row.hover();
  await row.getByRole('button', { name: 'Remove' }).click();
  await expect(row).toHaveCount(0);
  expect(await study()).toBeUndefined();
  await expect(page.locator('.ind-legend-row')).toHaveCount(1); // Volume
});

test('options expected move: the cone draws right of the last bar from mocked listed expiries', async ({
  page,
}) => {
  await page.addInitScript(() => localStorage.removeItem('tickerglass-indicators'));
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => {
    // (The app's settings-migration probe answers 404 in every e2e run, and CI has no api
    // behind the live-quote socket.)
    const expected = /^(Failed to load resource|WebSocket connection to '[^']*\/ws' failed)/;
    if (m.type() === 'error' && !expected.test(m.text())) errors.push(m.text());
  });
  const calls: string[] = [];
  const state: { body: unknown } = { body: null };
  await page.route('**/api/options/*/term*', (route) => {
    calls.push(new URL(route.request().url()).search);
    return route.fulfill({ json: state.body });
  });
  await page.goto('/?feed=synthetic');
  await page.waitForFunction(() => window.chart?.store.length > 0);

  // Expiries 7 and 28 days after the last bar (21:00 UTC), at 30% and 25% implied volatility.
  const { last, time } = await page.evaluate(() => {
    const s = window.chart.store;
    return { last: s.close[s.length - 1]!, time: s.time[s.length - 1]! };
  });
  const day = 86_400;
  const at = (days: number) => Math.floor(time / day) * day + days * day + 21 * 3600;
  state.body = {
    symbol: 'AAPL',
    spot: last,
    asOf: time,
    horizonDays: 30,
    partial: false,
    expiries: [
      { expiry: '2030-01-08', t: at(7), daysToExpiry: 7, atmIv: 0.3 },
      { expiry: '2030-01-29', t: at(28), daysToExpiry: 28, atmIv: 0.25 },
    ].map((e) => ({ ...e, expectedMove: 0, expectedMovePct: 0, upper: 0, lower: 0 })),
    failed: [],
    skipped: [],
  };

  await page.getByRole('button', { name: 'Indicators', exact: false }).first().click();
  await page.getByLabel('Search indicators').fill('Options Expected Move');
  await page.locator('.ind-row-name', { hasText: /^Options Expected Move$/ }).click();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);

  const row = page.locator('.ind-legend-row', {
    has: page.locator('.ind-legend-name', { hasText: 'OEM' }),
  });
  await expect(row).toHaveCount(1);
  await expect(row.locator('.ind-legend-inputs')).toHaveText('(Listed expirations, 1 month, 1)');
  // The last point's upper and lower prices.
  const move = last * 0.25 * Math.sqrt(28 / 365);
  const values = () =>
    page.evaluate(() => {
      const chart = window.chart;
      const study = chart.getStudies().find((s) => s.title.startsWith('OEM'));
      return study
        ? chart.getStudyValues(study.id, chart.store.length - 1).map((v) => v.value)
        : [];
    });
  await expect.poll(async () => (await values()).filter(Number.isFinite).length).toBe(2);
  const [upper, lower] = await values();
  expect(upper).toBeCloseTo(last + move, 1);
  expect(lower).toBeCloseTo(last - move, 1);
  await expect(row.locator('.ind-legend-value')).toHaveText([/^\d[\d,]*\.\d+$/, /^\d[\d,]*\.\d+$/]);
  expect(calls).toEqual(['?horizonDays=30']);
  expect(errors).toEqual([]);
});
