import type { Page } from '@playwright/test';
import { expect, test } from './fixtures';
import { mockMarket } from './market';

const move = (op: string, amount: number) => ({
  match: 'all',
  conditions: [{ kind: 'moving', left: { kind: 'price', field: 'close' }, op, amount, bars: 3 }],
});
const none = { match: 'all', conditions: [] };

const strategy = {
  schemaVersion: 1,
  id: 's1',
  name: 'Momentum',
  longEntry: move('movingUpPercent', 1),
  longExit: move('movingDownPercent', 1),
  shortEntry: none,
  shortExit: none,
  settings: {
    initialCapital: 10000,
    sizing: { mode: 'percentEquity', value: 100 },
    fractional: true,
    commission: { mode: 'percent', value: 0 },
    slippagePct: 0,
    fillAt: 'nextOpen',
    stopLossPct: 8,
    takeProfitPct: 0,
  },
  updatedAt: '2026-01-01T00:00:00.000Z',
};

async function open(page: Page, saved: object | null) {
  await mockMarket(page);
  if (saved)
    await page.addInitScript((s) => {
      localStorage.setItem(
        'tickerglass-strategies',
        JSON.stringify({ state: { strategies: [s], activeId: 's1' }, version: 1 }),
      );
    }, saved);
  await page.goto('/?feed=synthetic');
  await page.waitForFunction(
    () => (window as unknown as { chart?: { store: { length: number } } }).chart?.store.length,
  );
  await page.locator('#nav-tab-strategy').click();
}

const buy = (page: Page) => page.getByRole('region', { name: 'Buy when' });

async function add(page: Page, query: string, option: RegExp) {
  await buy(page).getByRole('button', { name: 'Add condition' }).click();
  await page.getByRole('combobox', { name: 'Search every indicator' }).fill(query);
  await page.getByRole('option', { name: option }).first().click();
}

test('an idea goes from the first screen to a result in one click', async ({ page }) => {
  await open(page, null);
  await expect(page.getByRole('heading', { name: 'Try a trading idea on AAPL' })).toBeVisible();
  await expect(page.locator('#nav-panel input, #nav-panel select')).toHaveCount(0);

  await page.getByRole('button', { name: /Follow the trend/ }).click();
  await expect(page.getByTestId('bt-say')).toHaveText(
    'Buy when the 20-bar average crosses above the 50-bar average. Sell when the 20-bar average crosses below the 50-bar average.',
  );
  await expect(page.getByTestId('bt-verdict')).toHaveText(/You would have (made|lost) /);
  await expect(page.getByTestId('bt-versus')).toContainText('Holding AAPL would have');

  await page.getByRole('slider', { name: 'Fast average' }).fill('10');
  await expect(page.getByTestId('bt-say')).toContainText('Buy when the 10-bar average');

  await page.getByRole('button', { name: 'Strategy actions' }).click();
  await page.getByRole('menuitem', { name: 'New idea' }).click();
  await page.getByRole('button', { name: /Back to Follow the trend/ }).click();
  await expect(page.getByTestId('bt-say')).toBeVisible();
});

test('building your own opens the rules, short selling behind a switch', async ({ page }) => {
  await open(page, null);
  await page.getByRole('button', { name: 'Build my own' }).click();
  await expect(page.getByText('Never sells on a rule.')).toBeVisible();
  await expect(page.getByRole('region', { name: 'Sell short when' })).toHaveCount(0);
  await page.getByRole('switch', { name: /short selling/ }).check();
  await expect(page.getByRole('region', { name: 'Sell short when' })).toBeVisible();

  await add(page, 'golden cross', /^Golden cross/);
  await expect(page.getByTestId('bt-say')).toContainText(
    'Buy when the 50-bar average crosses above the 200-bar average.',
  );
  await add(page, 'relative strength', /^Relative Strength Index/);
  const level = buy(page).getByRole('spinbutton', { name: 'A number' });
  await level.fill('60');
  await level.press('Enter');
  await expect(page.getByTestId('bt-say')).toContainText(
    'Buy when the 50-bar average crosses above the 200-bar average and RSI is above 60.',
  );
  await buy(page).getByRole('combobox', { name: 'How conditions combine' }).selectOption('any');
  await expect(page.getByTestId('bt-say')).toContainText('or RSI is above 60');
  await expect(page.getByTestId('bt-verdict')).toBeVisible();

  // Its settings are changed where it is used.
  await buy(page).getByRole('button', { name: 'Settings of RSI' }).click();
  const length = buy(page).getByRole('spinbutton', { name: 'RSI Length' });
  await length.fill('7');
  await expect(page.getByTestId('bt-say')).toContainText('the 7-bar RSI is above 60');
});

test('indicators that need more than the chart are worked out without drawing them', async ({
  page,
}) => {
  await open(page, null);
  await page.getByRole('button', { name: 'Build my own' }).click();
  await add(page, 'pivot points', /^Pivot Points/);
  await expect(page.getByTestId('bt-verdict')).toBeVisible();
  await add(page, 'hammer', /^Hammer/);
  await expect(page.getByTestId('bt-say')).toContainText('Hammer shows up');
  expect(
    await page.evaluate(() =>
      (window as unknown as { chart: { getStudies(): { title: string }[] } }).chart
        .getStudies()
        .filter((s) => /pivot|candle/i.test(s.title)),
    ),
  ).toEqual([]);
  await add(page, 'zigzag', /^Zig ?Zag/i);
  await expect(page.getByText(/changes its past values/)).toBeVisible();
});

test('a saved strategy loads with its result, without a Run button', async ({ page }) => {
  await open(page, strategy);
  await expect(page.getByTestId('bt-say')).toHaveText(
    'Buy when the close rises by 1% within 3 bars. Sell when the close falls by 1% within 3 bars, or after losing 8%.',
  );
  const verdict = page.getByTestId('bt-verdict');
  await expect(verdict).toHaveText(/You would have (made|lost) /);
  await expect(page.getByTestId('bt-run')).toHaveCount(0);
  await expect(
    page.getByRole('img', { name: 'Money over time, your rule against holding' }),
  ).toBeVisible();

  await page.getByRole('slider', { name: 'Safety stop' }).fill('0');
  await expect(page.getByTestId('bt-say')).not.toContainText('losing');

  await page.getByRole('button', { name: 'Money and costs' }).click();
  await page.getByRole('spinbutton', { name: 'Starting money' }).fill('5000');
  await page.getByRole('spinbutton', { name: 'Starting money' }).press('Enter');
  await expect(page.getByText(/Starting with \$5,000/)).toBeVisible();

  // A rule that can never hold says so instead of showing a flat result.
  await page.getByRole('button', { name: 'Change the rules' }).click();
  const amount = page
    .getByRole('region', { name: 'Buy when' })
    .getByRole('spinbutton', { name: 'Amount' });
  await amount.fill('5000');
  await amount.press('Enter');
  await expect(verdict).toHaveText('This rule never triggered');
});

test('trade bars are read with the arrow keys', async ({ page }) => {
  await open(page, strategy);
  const bars = page.getByRole('group', { name: 'Each trade' }).getByRole('button');
  await bars.last().focus();
  await page.keyboard.press('Home');
  await expect(bars.first()).toBeFocused();
  await expect(bars.first()).toHaveAttribute('aria-label', /^Trade 1: bought/);
});
