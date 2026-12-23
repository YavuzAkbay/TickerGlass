import type { Page } from '@playwright/test';
import { expect, openChartSettings, test } from './fixtures';
import { mockMarket, quote, SCREENER_ROWS } from './market';

/** D4d insider screener fields and the SEC sweep block, all against mocked endpoints. */

declare global {
  interface Window {
    chart: import('@tickerglass/engine').Chart;
  }
}

const INSIDERS: Record<string, Record<string, number | null>> = {
  NVDA: {
    insiderNetValue90d: -2_400_000,
    insiderNetShares90d: -20_000,
    insiderBuyers90d: 0,
    insiderSellers90d: 3,
  },
  MSFT: {
    insiderNetValue90d: 1_250_000,
    insiderNetShares90d: 3_000,
    insiderBuyers90d: 2,
    insiderSellers90d: 0,
  },
  AAPL: {
    insiderNetValue90d: 0,
    insiderNetShares90d: 0,
    insiderBuyers90d: 0,
    insiderSellers90d: 0,
  },
  TSLA: {
    insiderNetValue90d: null,
    insiderNetShares90d: null,
    insiderBuyers90d: null,
    insiderSellers90d: null,
  },
};

const rows = SCREENER_ROWS.map((r) => {
  const row = r as { symbol: string; values: Record<string, unknown> };
  return { ...r, values: { ...row.values, ...INSIDERS[row.symbol] } };
});

async function boot(page: Page) {
  const m = await mockMarket(page, {
    quotes: { NVDA: quote('NVDA', 101, 100), MSFT: quote('MSFT', 403, 400) },
    screener: { mode: 'server', rows },
  });
  await page.goto('/?feed=synthetic');
  await page.waitForFunction(() => window.chart?.getState() != null);
  const panel = page.getByRole('tabpanel', { name: 'Watchlist', exact: true });
  if (!(await panel.isVisible())) await page.locator('[data-panel="watchlist"]').click();
  await page.getByTestId('nav-open-screener').click();
  await expect(page.getByTestId('scr-root')).toBeVisible();
  return m;
}

test('insider columns: menu, request, signed values, null vs zero, CSV, sort', async ({ page }) => {
  const m = await boot(page);
  await expect(page.getByTestId('scr-row-NVDA')).toBeVisible();
  await page.getByTestId('scr-options-btn').click();
  await page.getByRole('menuitem', { name: 'Columns' }).click();
  await page.getByRole('menuitem', { name: /Insider net buying, 90 days/ }).click();
  await page.getByTestId('scr-options-btn').click();
  await page.getByRole('menuitem', { name: 'Columns' }).click();
  await page.getByRole('menuitem', { name: /Distinct insiders who bought/ }).click();

  await expect
    .poll(() => (m.screener.scanRequests.at(-1)?.fields as string[] | undefined) ?? [])
    .toEqual(expect.arrayContaining(['insiderNetValue90d', 'insiderBuyers90d']));
  await expect(page.getByTestId('scr-cell-insiderNetValue90d-NVDA')).toHaveText('−$2.4M');
  await expect(page.getByTestId('scr-cell-insiderNetValue90d-NVDA')).toHaveClass(/down/);
  await expect(page.getByTestId('scr-cell-insiderNetValue90d-MSFT')).toHaveText('+$1.3M');
  await expect(page.getByTestId('scr-cell-insiderNetValue90d-MSFT')).toHaveClass(/up/);
  await expect(page.getByTestId('scr-cell-insiderNetValue90d-AAPL')).toHaveText('$0');
  await expect(page.getByTestId('scr-cell-insiderNetValue90d-TSLA')).toHaveText('');
  await expect(page.getByTestId('scr-cell-insiderBuyers90d-MSFT')).toHaveText('2');
  await expect(page.getByTestId('scr-cell-insiderBuyers90d-AAPL')).toHaveText('0');
  await expect(page.getByTestId('scr-cell-insiderBuyers90d-TSLA')).toHaveText('');

  await page.getByTestId('scr-col-insiderNetValue90d').click();
  await expect
    .poll(() => m.screener.scanRequests.at(-1)?.sort)
    .toEqual({ field: 'insiderNetValue90d', dir: 'desc' });

  const [file] = await Promise.all([
    page.waitForEvent('download'),
    page.getByTestId('scr-more').click(),
    page.getByRole('menuitem', { name: 'Export view (CSV)' }).click(),
  ]);
  const text = await (await import('node:fs/promises')).readFile((await file.path())!, 'utf8');
  const lines = text.replace(/^\uFEFF/, '').split('\n');
  expect(lines[0]).toContain('Insider Net Value 90d (USD)');
  expect(lines[0]).toContain('Insider Buyers 90d');
  expect(text).toContain('-2400000');
});

test('rule builder offers the insider category after fundamentals', async ({ page }) => {
  const m = await boot(page);
  await page.getByTestId('scr-rules-btn').click();
  await page.getByTestId('rb-add-rule').first().click();
  const groups = page.getByTestId('rb-field').locator('optgroup');
  await expect(groups).toHaveCount(6);
  const labels = await groups.evaluateAll((els) => els.map((e) => e.getAttribute('label')));
  expect(labels.indexOf('Insiders')).toBe(labels.indexOf('Fundamentals') + 1);
  await page.getByTestId('rb-field').selectOption('insiderNetValue90d');
  await page.getByTestId('rb-value').fill('1M');
  await expect
    .poll(() => m.screener.scanRequests.at(-1)?.filter)
    .toEqual({ op: 'and', rules: [{ field: 'insiderNetValue90d', op: '>', value: 1e6 }] });
});

const SERVER_STATUS = {
  version: '0.0.0',
  provider: { id: null, name: null, configured: false, cacheSource: 'x' },
  auth: { enabled: false },
};

test('Server tab: insider sweep toggle, partial PUT, sweep now with status polling', async ({
  page,
}) => {
  const state = {
    cfg: {
      userAgent: 'Acme Research ops@acme.example',
      source: 'app',
      configured: true,
      locked: false,
      screenerInsiders: {
        enabled: false,
        symbols: 3000,
        swept: 0,
        pending: 3000,
        lastRunAt: null,
        running: false,
        error: null,
      },
    },
    puts: [] as unknown[],
    sweeps: 0,
    polls: 0,
    wake: false,
    wakeGets: 0,
  };
  await page.route('**/api/sec/config', async (route) => {
    if (route.request().method() === 'PUT') {
      const body = route.request().postDataJSON() as { screenerInsiders?: boolean };
      state.puts.push(body);
      if (body.screenerInsiders) state.wake = true;
      if (body.screenerInsiders !== undefined)
        state.cfg.screenerInsiders.enabled = body.screenerInsiders;
    } else if (state.wake && !state.cfg.screenerInsiders.running) {
      // The job wakes after the enable: running appears on the second status read.
      if (++state.wakeGets >= 2) {
        state.wake = false;
        state.cfg.screenerInsiders.running = true;
      }
    } else if (state.cfg.screenerInsiders.running && ++state.polls >= 2) {
      state.cfg.screenerInsiders = {
        ...state.cfg.screenerInsiders,
        running: false,
        swept: 3000,
        pending: 0,
        lastRunAt: '2026-12-16T10:00:00Z',
      };
    }
    return route.fulfill({ json: state.cfg });
  });
  await page.route('**/api/sec/insiders/sweep', (route) => {
    state.sweeps++;
    state.cfg.screenerInsiders.running = true;
    return route.fulfill({ status: 202, json: { started: true } });
  });
  await page.route('**/api/server/status', (route) => route.fulfill({ json: SERVER_STATUS }));
  await page.route('**/api/server/archive', (route) => route.fulfill({ status: 404, json: {} }));
  await page.route('**/api/backups', (route) => route.fulfill({ status: 404, json: {} }));
  await page.goto('/?feed=synthetic');
  await page.waitForFunction(() => window.chart?.store.length > 0);
  await openChartSettings(page);
  const dialog = page.getByRole('dialog', { name: 'Settings' });
  await dialog.getByRole('tab', { name: 'Server' }).click();
  await dialog.getByRole('tab', { name: 'SEC EDGAR' }).click();

  const block = dialog.getByTestId('sec-insiders');
  await expect(block.getByTestId('sec-insiders-sweep')).toHaveCount(0);
  await dialog.getByLabel('Fill insider fields for the screener').click();
  await expect.poll(() => state.puts).toEqual([{ screenerInsiders: true }]);
  await expect(block.getByTestId('sec-insiders-status')).toContainText('Not swept yet');
  // Enabling alone starts polling: the job wakes later and its run is picked up and finished.
  await expect(block.getByTestId('sec-insiders-status')).toContainText('Sweeping insider trades', {
    timeout: 20_000,
  });
  await expect(block.getByTestId('sec-insiders-status')).toContainText('3,000 of 3,000', {
    timeout: 30_000,
  });
  await block.getByTestId('sec-insiders-sweep').click();
  await expect.poll(() => state.sweeps).toBe(1);
});
