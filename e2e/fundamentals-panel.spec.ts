import type { Page } from '@playwright/test';
import { expect, test } from './fixtures';

declare global {
  interface Window {
    chart: import('@tickerglass/engine').Chart;
  }
}

const B = 1e9;
const YEARS = ['2025-09-30', '2024-09-30', '2023-09-30', '2022-09-30'];
const QUARTERS = ['2025-09-30', '2025-06-30', '2025-03-31', '2024-12-31', '2024-09-30'];

/** Statements shaped like the provider's: newest period first, costs negative in cash flow. */
function statements(periods: string[], scale: number, net?: number) {
  const row = (latest: number) => periods.map((_, i) => latest * scale * (1 - i * 0.07) * B);
  return {
    income: {
      periods,
      rows: {
        'Total Revenue': row(416),
        'Gross Profit': row(195),
        'Operating Income': row(133),
        'Net Income': row(net ?? 112),
        'Diluted EPS': periods.map((_, i) => 7.46 * scale * (1 - i * 0.06)),
        EBITDA: row(144),
        'Diluted Average Shares': periods.map(() => 15 * B),
        'Tax Provision': row(21),
      },
    },
    cashflow: {
      periods,
      rows: { 'Operating Cash Flow': row(111), 'Capital Expenditure': row(-13) },
    },
    balance: {
      periods,
      rows: {
        'Total Assets': row(359),
        'Total Liabilities Net Minority Interest': row(285),
        'Total Debt': row(112),
        'Cash And Cash Equivalents': row(36),
        'Stockholders Equity': row(74),
      },
    },
  };
}

const fundamentals = (net?: number) => ({
  info: { currency: 'USD', marketCap: 3900 * B, trailingPE: 34.8, longName: 'Apple Inc.' },
  financials: {
    ...statements(YEARS, 1, net),
    quarterly: statements(QUARTERS, 0.25, net),
  },
});

const peer = (symbol: string, name: string, i: number, self = false) => ({
  symbol,
  name,
  mcap: (3900 - i * 420) * B,
  pe: [34.8, 33.1, 24.6, 28.9, 52.4, 21.7, 410][i]!,
  fwdPe: [31.2, 28.4, 19.8, 24.1, 33.9, 18.2, 90][i]!,
  divYield: [0.4, 0.7, 0.5, 0, 0.03, 2.9, 1.1][i]!,
  perf1y: [9.8, 16.2, 41.5, 3.4, 33.7, -12.4, 62][i]!,
  chg1d: [-0.7, 0.4, 1.2, -0.3, 2.1, -1.4, 0.2][i]!,
  self,
});

const PEERS = {
  symbol: 'AAPL',
  sector: 'Technology',
  industry: 'Consumer Electronics',
  basis: 'sector',
  rows: [
    peer('AAPL', 'Apple Inc.', 0, true),
    peer('MSFT', 'Microsoft Corporation', 1),
    peer('GOOG', 'Alphabet Inc.', 2),
    peer('META', 'Meta Platforms', 3),
    peer('AVGO', 'Broadcom Inc.', 4),
    peer('CSCO', 'Cisco Systems', 5),
    peer('PLTR', 'Palantir Technologies', 6),
  ],
};

async function mock(page: Page, opts: { body?: unknown; peersFail?: boolean } = {}) {
  await page.route('**/api/fundamentals/**', (route) =>
    route.fulfill({ json: opts.body ?? fundamentals() }),
  );
  await page.route('**/api/peers/**', (route) =>
    opts.peersFail
      ? route.fulfill({ status: 500, json: { detail: 'mock failure' } })
      : route.fulfill({ json: PEERS }),
  );
}

async function open(page: Page) {
  await page.goto('/?feed=synthetic');
  await page.waitForFunction(() => window.chart?.store.length > 0);
  await page.getByRole('tab', { name: 'Fundamentals', exact: true }).click();
  await expect(page.getByTestId('fund-panel')).toBeVisible();
}

test('one page: flow, statements, valuation and peers, on one period switch', async ({ page }) => {
  await mock(page);
  await open(page);
  await expect(page.getByTestId('fund-flow-title')).toHaveText('Where the money goes, Sep 2025');
  await expect(page.getByTestId('fund-flow-net')).toContainText('Net income');
  await page.getByTestId('fund-period').first().click();
  await expect(page.getByTestId('fund-flow-title')).toHaveText('Where the money goes, Sep 2022');
  await expect(page.getByTestId('fund-group-balance')).toContainText('Total debt');
  await expect(page.getByTestId('fund-val-pe')).toContainText('34.8x');
  await expect(page.getByTestId('fund-peer-gauge-pe')).toContainText('or more');
  await page.getByTestId('fund-val-pe').getByRole('button').click();
  await expect(page.getByTestId('fund-val-periods')).toContainText('Sep 2023');

  await page.getByTestId('fund-basis-quarterly').click();
  await expect(page.getByTestId('fund-flow-title')).toHaveText('Where the money goes, Sep 2025');
  await expect(page.getByTestId('fund-period')).toHaveCount(5);

  await page.getByTestId('fund-show-all').click();
  await expect(page.getByTestId('fund-row-Tax Provision')).toBeVisible();

  await page.getByTestId('fund-peers-all').click();
  await page.getByTestId('fund-peer-MSFT').click();
  await expect.poll(() => page.evaluate(() => window.chart.getSymbol())).toBe('MSFT');
});

test('a statement line plots on the chart and gives the chart its room back', async ({ page }) => {
  await mock(page);
  await open(page);
  await page.getByTestId('section-size').click();
  await expect(page.locator('.navigator.wide')).toHaveCount(1);
  await expect(page.locator('.nav-head').getByTestId('fund-basis')).toBeVisible();

  await page.getByTestId('fund-row-revenue').click();
  await page.getByTestId('fund-plot-revenue').click();
  await expect(page.locator('.navigator.wide')).toHaveCount(0);
  await expect(page.locator('.ind-legend-name', { hasText: 'Revenue' })).toHaveCount(1);
  await expect(page.getByText(/Revenue added under the .* chart/)).toBeVisible();
});

test('a loss reads as a figure, and failing peers leave the statements', async ({ page }) => {
  await mock(page, { body: fundamentals(-18), peersFail: true });
  await open(page);
  await expect(page.getByTestId('fund-figure-net')).toContainText('Net loss');
  await expect(page.getByTestId('fund-flow-net')).toHaveCount(0);
  await expect(page.getByTestId('fund-statement')).toBeVisible();
  await expect(page.getByText(/Peers unavailable/)).toBeVisible();
});

test('a symbol without statements still compares with its peers', async ({ page }) => {
  await mock(page, { body: { info: {}, financials: {} } });
  await open(page);
  await expect(page.getByTestId('fund-empty')).toBeVisible();
  await expect(page.getByTestId('fund-valuation')).toHaveCount(0);
  await expect(page.getByTestId('fund-peer-gauge-pe')).toBeVisible();
});
