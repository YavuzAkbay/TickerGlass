import type { Page } from '@playwright/test';
import { expect, test } from './fixtures';
import {
  hotlistRow,
  mockBars,
  mockBreadth,
  mockHotlists,
  mockMarket,
  mockSnapshots,
  quote,
  type BarsMock,
  type BarsMockOptions,
  type BreadthMockOptions,
  type HotlistsMockOptions,
} from './market';

declare global {
  interface Window {
    chart: import('@tickerglass/engine').Chart;
  }
}

const QUOTES = {
  '^GSPC': quote('^GSPC', 6100, 6000),
  '^IXIC': quote('^IXIC', 19800, 20000),
  '^DJI': quote('^DJI', 44000, 44000),
  '^VIX': quote('^VIX', 18, 20),
  XLK: quote('XLK', 220, 200), // +10 % live, replaces the snapshot's 1D
  XLE: quote('XLE', 100.8, 100),
  XLV: quote('XLV', 99.7, 100),
  XLF: quote('XLF', 98.8, 100),
  NVDA: quote('NVDA', 110, 100),
};

const SECTOR_SNAPS = {
  XLK: { chg1d: 0.4, perf1w: 2, perf1m: 5, perfYtd: 21 },
  XLF: { chg1d: -1.2, perf1w: 0.5, perf1m: 3, perfYtd: 9 },
  XLE: { chg1d: 0.8, perf1w: -3, perf1m: -6, perfYtd: -2 },
  XLV: { chg1d: -0.3, perf1w: 1, perf1m: 1, perfYtd: 4 },
};

const HOT: HotlistsMockOptions['rows'] = {
  gainers: [hotlistRow('NVDA', 3, 101, 3), hotlistRow('AMD', 2, 150, 2)],
  losers: [hotlistRow('INTC', -4, 20, -4)],
  gapUp: [hotlistRow('TSLA', 5, 250, 3)],
};

const scanRow = (symbol: string, group: string, mcap: number, chg1d: number) => ({
  symbol,
  name: `${symbol} Inc`,
  cls: 'stocks',
  group,
  exchange: 'NASDAQ',
  stale: false,
  values: { last: 100, chg1d, mcap, sector: group, perf1w: chg1d, perf1m: chg1d, perfYtd: chg1d },
});
const HEAT_ROWS = [
  scanRow('NVDA', 'Technology', 3e12, 2.5),
  scanRow('AAPL', 'Technology', 3e12, -1),
  scanRow('XOM', 'Energy', 5e11, 1.2),
  scanRow('JPM', 'Financials', 6e11, -0.4),
  scanRow('LLY', 'Health Care', 7e11, 0.3),
  scanRow('WMT', 'Consumer Staples', 6e11, -2.2),
];

async function boot(
  page: Page,
  opts: { breadth?: BreadthMockOptions; mode?: 'server' | 'off' } = {},
) {
  const market = await mockMarket(page, {
    quotes: QUOTES,
    screener: { mode: opts.mode ?? 'server', rows: HEAT_ROWS },
  });
  const hotlists = await mockHotlists(page, { rows: HOT });
  const snapshots = await mockSnapshots(page, { rows: SECTOR_SNAPS });
  const breadth = await mockBreadth(page, opts.breadth);
  await page.goto('/?feed=synthetic');
  await page.waitForFunction(() => window.chart?.getState() != null);
  return { market, hotlists, snapshots, breadth };
}

const open = async (page: Page) => {
  await page.getByTestId('nav-open-overview').click();
  await expect(page.getByTestId('ov-root')).toBeVisible();
};
const chartSymbol = (page: Page) => page.evaluate(() => window.chart.getState().symbol);

test('opens from the rail, shows index tiles with live quotes, and closes', async ({ page }) => {
  await boot(page);
  await open(page);

  await expect(page.getByTestId('ov-index-last-^GSPC')).toHaveText('6,100.00');
  await expect(page.getByTestId('ov-index-chg-^GSPC')).toHaveText('+1.67%');
  await expect(page.getByTestId('ov-index-chg-^IXIC')).toHaveText('−1.00%');
  await expect(page.getByTestId('ov-asof')).toContainText('2026-11-05');

  await page.getByTestId('ov-back').click();
  await expect(page.getByTestId('ov-root')).toHaveCount(0);
});

test('Alt+Shift+O opens the screen and Escape closes it', async ({ page }) => {
  await boot(page);
  await page.keyboard.press('Alt+Shift+o');
  await expect(page.getByTestId('ov-root')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('ov-root')).toHaveCount(0);
});

test('breadth tiles show the stored values, the day change and the as-of day', async ({ page }) => {
  const { breadth } = await boot(page);
  await open(page);

  await expect(page.getByTestId('ov-breadth-ABOVE50-value')).toHaveText('61.2%');
  await expect(page.getByTestId('ov-breadth-ABOVE20-value')).toHaveText('42.5%');
  // One as-of day in the section header; tiles only state a date when theirs is older.
  await expect(page.getByTestId('ov-breadth-asof')).toHaveText('As of 2026-11-05');
  await expect(page.locator('[data-testid$="-asof"][data-testid^="ov-breadth-"]')).toHaveCount(1);
  await expect(page.getByTestId('ov-breadth-ABOVE50')).toHaveAttribute(
    'aria-label',
    /Above 50-day average 61\.2 %.*pt on the day\. Open on chart/,
  );
  await expect(page.getByTestId('ov-breadth-advdec-a')).toContainText('310');
  await expect(page.getByTestId('ov-breadth-advdec-b')).toContainText('180');
  await expect(page.getByTestId('ov-breadth-hilo-a')).toContainText('38');
  await expect(page.getByTestId('ov-breadth-MCO-value')).toHaveText('−4.1');
  await expect(page.getByTestId('ov-breadth-MCO-value')).toHaveClass(/down/);
  await expect(page.getByTestId('ov-breadth-foot')).toContainText('500 stocks');
  await expect
    .poll(() => breadth.barRequests.sort())
    .toEqual([
      'BREADTH:SP500.ABOVE20',
      'BREADTH:SP500.ABOVE200',
      'BREADTH:SP500.ABOVE50',
      'BREADTH:SP500.MCO',
    ]);
});

test('clicking a breadth tile opens its series on the chart', async ({ page }) => {
  await boot(page);
  await open(page);
  await page.getByTestId('ov-breadth-ABOVE50').click();
  await expect(page.getByTestId('ov-root')).toHaveCount(0);
  await expect.poll(() => chartSymbol(page)).toBe('BREADTH:SP500.ABOVE50');
});

test('picking another universe reloads breadth and movers; empty breadth explains itself', async ({
  page,
}) => {
  const { market, hotlists, breadth } = await boot(page);
  await open(page);
  await expect(page.getByTestId('ov-universe-sp500')).toHaveAttribute('aria-pressed', 'true');
  await expect.poll(() => hotlists.requests.some((r) => r.universe === 'list:sp500')).toBe(true);

  // The heatmap scans the picked universe's members (top 500 by market cap).
  await page.getByTestId('ov-heatmap').scrollIntoViewIfNeeded();
  const scanned = () => market.screener.scanRequests.map((r) => JSON.stringify(r.universe));
  await expect.poll(scanned).toEqual([JSON.stringify({ kind: 'list', id: 'sp500' })]);
  expect(market.screener.scanRequests[0]).toMatchObject({
    limit: 500,
    sort: { field: 'mcap', dir: 'desc' },
  });
  await page.getByTestId('ov-universe-ndx100').click();
  await expect.poll(() => scanned().at(-1)).toBe(JSON.stringify({ kind: 'list', id: 'ndx100' }));
  await expect.poll(() => hotlists.requests.some((r) => r.universe === 'list:ndx100')).toBe(true);
  await expect.poll(() => breadth.barRequests).toContain('BREADTH:NDX100.MCO');
  await expect(page.getByTestId('ov-breadth-foot')).toContainText('100 stocks');

  // STOCKS has no breadth in this mock: the empty state.
  await page.getByTestId('ov-universe-stocks').click();
  await expect(page.getByTestId('ov-breadth-empty')).toBeVisible();
  await expect.poll(() => hotlists.requests.some((r) => r.universe === 'stocks')).toBe(true);

  // The choice persists.
  await page.reload();
  await page.waitForFunction(() => window.chart?.getState() != null);
  await open(page);
  await expect(page.getByTestId('ov-universe-stocks')).toHaveAttribute('aria-pressed', 'true');
});

test('sectors: sorted bars, period toggle, live 1D overlay, pick, open in chart', async ({
  page,
}) => {
  await boot(page);
  await open(page);

  const order = () =>
    page
      .locator('[data-testid^="ov-sector-val-"]')
      .evaluateAll((els) =>
        els.map((e) => e.getAttribute('data-testid')!.replace('ov-sector-val-', '')),
      );
  // 1D: XLK is +10 % live (220 vs 200); XLV -0.3 and XLF -1.2 are the weakest.
  await expect(page.getByTestId('ov-sector-val-XLK')).toHaveText('+10.00%');
  // The sectors without a quote of their own get the mock's flat +1.01 %: they sit in between.
  expect((await order())[0]).toBe('XLK');
  expect((await order()).slice(-2)).toEqual(['XLV', 'XLF']);

  await page.getByTestId('ov-period-1M').click();
  await expect(page.getByTestId('ov-period-1M')).toHaveAttribute('aria-pressed', 'true');
  // No snapshot row: unknown, and last.
  await expect(page.getByTestId('ov-sector-val-XLU')).toHaveText('—');
  await expect(page.getByTestId('ov-sector-val-XLK')).toHaveText('+5.00%');
  expect((await order()).slice(0, 4)).toEqual(['XLK', 'XLF', 'XLV', 'XLE']);
  await page.getByTestId('ov-period-YTD').click();
  await expect(page.getByTestId('ov-sector-val-XLK')).toHaveText('+21.00%');
  await expect(page.getByTestId('ov-sector-val-XLE')).toHaveText('−2.00%');

  await page.getByTestId('ov-sector-XLF').click();
  await expect(page.getByTestId('ov-sector-XLF')).toHaveAttribute('aria-pressed', 'true');
  await page.getByTestId('ov-sector-open').click();
  await expect(page.getByTestId('ov-root')).toHaveCount(0);
  await expect.poll(() => chartSymbol(page)).toBe('XLF');
});

test('picking a sector narrows the heatmap and movers, not breadth; the chip clears it', async ({
  page,
}) => {
  const { market } = await boot(page);
  await open(page);
  await expect(page.getByTestId('ov-sector-chip')).toHaveCount(0);

  await page.getByTestId('ov-sector-XLK').click();
  await expect(page.getByTestId('ov-sector-chip')).toHaveText('Technology');
  await expect(page.getByTestId('ov-breadth-scope')).toContainText('whole universe');
  const sector = { field: 'sector', op: 'in', value: ['Technology', 'Information Technology'] };
  const filtered = () =>
    market.screener.scanRequests
      .filter((r) => JSON.stringify(r.filter).includes('"sector"'))
      .map((r) => ({ sort: r.sort, rules: r.filter!.rules }));
  await expect.poll(filtered).toEqual(
    expect.arrayContaining([
      { sort: { field: 'mcap', dir: 'desc' }, rules: [sector] },
      {
        sort: { field: 'chg1d', dir: 'desc' },
        rules: [{ field: 'chg1d', op: '>', value: 0 }, sector],
      },
      {
        sort: { field: 'chg1d', dir: 'asc' },
        rules: [{ field: 'chg1d', op: '<', value: 0 }, sector],
      },
    ]),
  );

  // The period drives the movers too.
  await page.getByTestId('ov-period-1W').click();
  await expect.poll(() => filtered().map((r) => r.sort.field)).toContain('perf1w');

  await page.getByTestId('ov-sector-chip').click();
  await expect(page.getByTestId('ov-sector-chip')).toHaveCount(0);
  await expect(page.getByTestId('ov-breadth-scope')).toHaveCount(0);
  // Picking the same row again clears it as well.
  await page.getByTestId('ov-sector-XLK').click();
  await page.getByTestId('ov-sector-XLK').click();
  await expect(page.getByTestId('ov-sector-chip')).toHaveCount(0);
});

test('movers: gainers and losers with live prices, rows open the chart, any hotlist', async ({
  page,
}) => {
  const { hotlists } = await boot(page);
  await open(page);

  const rows = page.getByTestId('ov-movers').locator('.hl-row');
  await expect(rows).toHaveCount(3);
  expect(hotlists.requests.filter((r) => r.universe === 'list:sp500').map((r) => r.kind)).toEqual(
    expect.arrayContaining(['gainers', 'losers']),
  );
  // The price is live; the change is the one the ranking used, not the live +10 %.
  await expect(page.getByTestId('hl-last-NVDA')).toHaveText('110.00');
  await expect(page.getByTestId('hl-chg-NVDA')).toHaveText('+3.00%');

  await page.getByTestId('hl-kind').selectOption('gapUp');
  await expect(rows).toHaveCount(1);
  await page.getByTestId('hl-kind').selectOption('gapDown');
  await expect(page.getByTestId('hl-none')).toBeVisible();

  await page.getByTestId('hl-kind').selectOption('losers');
  await page.getByTestId('hl-row-INTC').click();
  await expect(page.getByTestId('ov-root')).toHaveCount(0);
  await expect.poll(() => chartSymbol(page)).toBe('INTC');
});

test('heatmap loads when scrolled into view, grouped by sector, and follows the sector period', async ({
  page,
}) => {
  await boot(page);
  await open(page);
  await page.getByTestId('ov-heatmap').scrollIntoViewIfNeeded();

  await expect(page.locator('[data-testid^="hm-tile-"]').first()).toBeVisible();
  await expect(page.locator('[data-testid^="hm-tile-"]')).toHaveCount(HEAT_ROWS.length);
  await expect(page.getByTestId('hm-color')).toHaveValue('change1d');
  await page.getByTestId('ov-period-1W').click();
  await expect(page.getByTestId('hm-color')).toHaveValue('perf1w');
  // The screen's colour is local: the shared heatmap pref (screener, watchlists) is untouched.
  const shared = await page.evaluate(() => localStorage.getItem('tickerglass-heatmap'));
  expect(shared === null || JSON.parse(shared).state.colorBy === 'change1d').toBe(true);
  // The picker overrides until the period changes again.
  await page.getByTestId('hm-color').selectOption('rsi');
  await page.getByTestId('ov-period-1M').click();
  await expect(page.getByTestId('hm-color')).toHaveValue('perf1m');

  // Enter on the focused tile opens it in the chart and leaves the screen.
  await page.getByTestId('hm-map').focus();
  await page.keyboard.press('Home');
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('ov-root')).toHaveCount(0);
  await expect.poll(() => chartSymbol(page)).toBe('NVDA');
});

test('without a screener snapshot the snapshot sections explain it and breadth stays empty', async ({
  page,
}) => {
  await boot(page, { mode: 'off', breadth: { universes: [] } });
  await open(page);
  await expect(page.getByTestId('ov-movers-empty')).toBeVisible();
  await expect(page.getByTestId('ov-breadth-empty')).toBeVisible();
  await expect(page.getByTestId('ov-asof')).toHaveCount(0);
});

test('screenshots', async ({ page }) => {
  test.skip(!process.env.OV_SHOTS, 'set OV_SHOTS=1 to write /tmp/tg-overview-*.png');
  await boot(page);
  await open(page);
  await page.getByTestId('ov-heatmap').scrollIntoViewIfNeeded();
  await expect(page.locator('[data-testid^="hm-tile-"]').first()).toBeVisible();
  await page
    .getByTestId('ov-root')
    .evaluate(() => document.querySelector('.ov-scroll')!.scrollTo(0, 0));
  await page.setViewportSize({ width: 1440, height: 1500 });
  await page.waitForTimeout(500);
  await page.screenshot({ path: '/tmp/tg-overview-wide.png' });
  await page.setViewportSize({ width: 700, height: 2200 });
  await page.waitForTimeout(500);
  await page.screenshot({ path: '/tmp/tg-overview-narrow.png' });
});

// ------------------------------------------------------------------ rotation (RRG)

/** Http feed (no `?feed=`): the rotation card reads `/api/bars`, answered by `mockBars`. */
async function bootRotation(
  page: Page,
  opts: { bars?: BarsMockOptions } = {},
): Promise<{ bars: BarsMock }> {
  await mockMarket(page, { quotes: QUOTES, screener: { mode: 'server', rows: HEAT_ROWS } });
  await mockHotlists(page, { rows: HOT });
  await mockSnapshots(page, { rows: SECTOR_SNAPS });
  await mockBreadth(page);
  const bars = await mockBars(page, opts.bars);
  await page.goto('/');
  await page.waitForFunction(() => window.chart?.getState() != null);
  return { bars };
}

const SECTOR_ETFS = ['XLK', 'XLF', 'XLE', 'XLV', 'XLI', 'XLY', 'XLP', 'XLU', 'XLB', 'XLRE', 'XLC'];

async function openRotation(page: Page) {
  await open(page);
  await page.getByTestId('ov-rotation').scrollIntoViewIfNeeded();
}

test('rotation: loads on scroll, plots the sectors against SPY, tail setting and hide/show', async ({
  page,
}) => {
  const { bars } = await bootRotation(page);
  await open(page);
  // Not loaded before the card is seen (the page is tall enough to keep it below the fold).
  await page.getByTestId('ov-rotation').scrollIntoViewIfNeeded();
  await expect(page.getByTestId('rrg-chart')).toBeVisible();
  for (const s of SECTOR_ETFS) await expect(page.getByTestId(`rrg-head-${s}`)).toBeVisible();
  await expect.poll(() => bars.requests.filter((r) => r.startsWith('SPY:'))).toEqual(['SPY:600']);
  await page.getByTestId('rrg-options').click();
  await expect(page.getByTestId('rrg-bench-SPY')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByTestId('rrg-frame-weekly')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByTestId('rrg-tail-n')).toHaveText('8');
  // Head + 8 tail points = 8 dots per series.
  await expect(page.getByTestId('rrg-series-XLK').locator('circle')).toHaveCount(9);
  await expect(page.getByTestId('rrg-ratio-XLK')).toHaveText(/^\d{2,3}\.\d{2}$/);

  // Tail length: no new requests, one dot more per step.
  const before = bars.requests.length;
  await page.getByTestId('rrg-tail').fill('3');
  await expect(page.getByTestId('rrg-tail-n')).toHaveText('3');
  await expect(page.getByTestId('rrg-series-XLK').locator('circle')).toHaveCount(4);
  expect(bars.requests.length).toBe(before);

  // Hide and show a symbol; the choice is stored per source.
  await page.getByTestId('rrg-toggle-XLK').click();
  await expect(page.getByTestId('rrg-head-XLK')).toHaveCount(0);
  // Hiding the hovered series does not leave the others dimmed.
  await expect(page.locator('.rrg-series.dim')).toHaveCount(0);
  await expect(page.getByTestId('rrg-row-XLK')).toBeVisible();
  await expect(page.getByTestId('rrg-toggle-XLK')).toHaveAttribute('aria-pressed', 'false');
  await page.reload();
  await page.waitForFunction(() => window.chart?.getState() != null);
  await openRotation(page);
  await expect(page.getByTestId('rrg-head-XLE')).toBeVisible();
  await expect(page.getByTestId('rrg-head-XLK')).toHaveCount(0);
  await page.getByTestId('rrg-options').click();
  await expect(page.getByTestId('rrg-tail-n')).toHaveText('3');
  await page.keyboard.press('Escape');
  await page.getByTestId('rrg-toggle-XLK').click();
  await expect(page.getByTestId('rrg-head-XLK')).toBeVisible();
});

test('rotation: daily timeframe, custom benchmark and a failing symbol', async ({ page }) => {
  const { bars } = await bootRotation(page, {
    bars: { fail: ['XLU'], short: { XLB: 40 }, offsets: { XLK: -3600, XLE: 14.5 * 3600 } },
  });
  await openRotation(page);
  await expect(page.getByTestId('rrg-chart')).toBeVisible();
  await expect(page.getByTestId('rrg-nodata')).toContainText('XLU');
  await expect(page.getByTestId('rrg-nohistory')).toContainText('XLB');
  await expect(page.getByTestId('rrg-head-XLB')).toHaveCount(0);

  await page.getByTestId('rrg-options').click();
  await page.getByTestId('rrg-frame-daily').click();
  await expect(page.getByTestId('rrg-frame-daily')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByTestId('rrg-series-XLK').locator('circle')).toHaveCount(9);

  // Bars stamped at other times of day (XLK 23:00 the evening before, XLE 14:30) still align.
  await expect(page.getByTestId('rrg-head-XLK')).toBeVisible();
  await expect(page.getByTestId('rrg-head-XLE')).toBeVisible();

  await page.getByTestId('rrg-bench-QQQ').click();
  await expect.poll(() => bars.requests.some((r) => r.startsWith('QQQ:'))).toBe(true);
  // Custom keeps QQQ pressed until a valid symbol is committed; an empty blur closes the field.
  await page.getByTestId('rrg-bench-custom').click();
  await expect(page.getByTestId('rrg-bench-input')).toBeFocused();
  await expect(page.getByTestId('rrg-bench-QQQ')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByTestId('rrg-bench-custom')).toHaveAttribute('aria-pressed', 'false');
  await page.getByTestId('rrg-bench-input').blur();
  await expect(page.getByTestId('rrg-bench-input')).toHaveCount(0);
  await page.getByTestId('rrg-bench-custom').click();
  await page.getByTestId('rrg-bench-input').fill('iwm');
  await page.getByTestId('rrg-bench-input').press('Enter');
  await expect.poll(() => bars.requests.some((r) => r.startsWith('IWM:'))).toBe(true);
  await expect(page.getByTestId('rrg-bench-custom')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByTestId('rrg-bench-QQQ')).toHaveAttribute('aria-pressed', 'false');
});

test('rotation: a watchlist as the source, and clicking a head opens it on the chart', async ({
  page,
  server,
}) => {
  const t = new Date(Date.UTC(2026, 0, 1)).toISOString();
  server.watchlists.set('wl-mix', {
    id: 'wl-mix',
    name: 'Mix',
    revision: 1,
    createdAt: t,
    updatedAt: t,
    items: [
      { type: 'symbol', symbol: 'AAPL' },
      { type: 'section', id: 's1', title: 'Other' },
      { type: 'symbol', symbol: 'MSFT' },
      { type: 'symbol', symbol: 'AAPL/MSFT' },
      { type: 'symbol', symbol: 'BREADTH:SP500.MCO' },
    ],
  });
  await bootRotation(page);
  await openRotation(page);
  await page.getByTestId('rrg-source').selectOption('list:wl-mix');
  await expect(page.getByTestId('rrg-head-AAPL')).toBeVisible();
  await expect(page.getByTestId('rrg-head-MSFT')).toBeVisible();
  await expect(page.locator('[data-testid^="rrg-head-"]')).toHaveCount(2);
  await expect(page.getByTestId('rrg-head-XLK')).toHaveCount(0);

  await page.getByTestId('rrg-head-MSFT').click();
  await expect(page.getByTestId('ov-root')).toHaveCount(0);
  await expect.poll(() => chartSymbol(page)).toBe('MSFT');
});

test('rotation: a legend row opens the symbol; a failing benchmark shows an error with retry', async ({
  page,
}) => {
  await bootRotation(page, { bars: { fail: ['SPY'] } });
  await openRotation(page);
  await expect(page.getByRole('alert')).toContainText('Could not load the benchmark SPY');
  await page.getByTestId('rrg-options').click();
  await page.getByTestId('rrg-bench-QQQ').click();
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('rrg-chart')).toBeVisible();
  await page.getByTestId('rrg-open-XLE').click();
  await expect.poll(() => chartSymbol(page)).toBe('XLE');
});
