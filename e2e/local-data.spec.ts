/**
 * Imported data (docs/local-data.md) against the real API, unlike the other specs: it starts a
 * throwaway one (demo provider, database in a temporary folder) and sends the page's `/api`
 * requests there, so nothing reaches a backend already running on the machine. Skipped where
 * the API environment is not installed (`uv sync` in `api/`), such as the web CI job.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { createServer, type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { expect, openChartSettings, test } from './fixtures';

declare global {
  interface Window {
    chart: import('@tickerglass/engine').Chart;
  }
}

const API_BIN = resolve('api/.venv/bin/tickerglass-api');
const SYMBOL = 'LOCAL:E2E';
const DAYS = 40;

/** `DAYS` daily bars from 2025-01-01. */
const CSV = [
  'Date,Open,High,Low,Close,Volume',
  ...Array.from({ length: DAYS }, (_, i) => {
    const day = new Date(Date.UTC(2025, 0, 1 + i)).toISOString().slice(0, 10);
    const open = 100 + i;
    return `${day},${open},${open + 3},${open - 2},${open + 1},${1000 + i}`;
  }),
].join('\n');

const freePort = () =>
  new Promise<number>((done, fail) => {
    const probe = createServer();
    probe.once('error', fail);
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address() as AddressInfo;
      probe.close(() => done(port));
    });
  });

let api: ChildProcess | undefined;
let dir: string | undefined;
let origin = '';
let log = '';

test.skip(!existsSync(API_BIN), 'needs the API environment: run `uv sync` in api/');

test.beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'tg-e2e-local-'));
  const port = await freePort();
  origin = `http://127.0.0.1:${port}`;
  // Run in the temporary folder with a bare environment: no `.env`, none of the shell's settings.
  api = spawn(API_BIN, [], {
    cwd: dir,
    env: {
      PATH: process.env.PATH,
      HOME: dir,
      DATABASE_URL: `sqlite:///${join(dir, 'tickerglass.db')}`,
      MARKET_PROVIDER: 'demo',
      SCREENER_ENABLED: 'false',
      API_HOST: '127.0.0.1',
      API_PORT: String(port),
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  api.stdout?.on('data', (chunk: Buffer) => (log += chunk.toString()));
  api.stderr?.on('data', (chunk: Buffer) => (log += chunk.toString()));
  await expect
    .poll(
      async () => {
        if (api?.exitCode !== null) throw new Error(`the API stopped:\n${log}`);
        // Refused until it listens: the poll tries again.
        return fetch(`${origin}/api/health`).then(
          (res) => res.status,
          () => 0,
        );
      },
      { timeout: 45_000 },
    )
    .toBe(200);
});

test.afterAll(async () => {
  if (api && api.exitCode === null) {
    const stopped = new Promise((done) => api!.once('exit', done));
    api.kill();
    await stopped;
  }
  if (dir) rmSync(dir, { recursive: true, force: true });
});

test('imported data: preview and import a CSV, chart it, delete it', async ({ page }) => {
  // Registered after the fixture's mock, so it wins: every API call goes to the throwaway API.
  // `continue` keeps the browser's own request, uploaded file included.
  await page.route(
    (url) => url.pathname.startsWith('/api/'),
    (route) => {
      const { pathname, search } = new URL(route.request().url());
      return route.continue({ url: `${origin}${pathname}${search}` });
    },
  );
  // No live stream is under test; keep the socket away from the dev server's proxy target.
  await page.routeWebSocket(
    (url) => url.pathname === '/ws',
    () => {},
  );
  const failures: string[] = [];
  page.on('pageerror', (err) => failures.push(err.message));

  await page.goto('/');
  await page.waitForFunction(() => window.chart?.store.length > 0);

  await openChartSettings(page);
  const dialog = page.getByRole('dialog').first();
  await dialog.getByRole('tab', { name: 'Data source' }).click();
  await dialog.getByRole('tab', { name: 'Your files' }).click();
  await expect(dialog.getByTestId('local-empty')).toBeVisible();

  await dialog.getByLabel('CSV file', { exact: true }).setInputFiles({
    name: 'e2e.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from(CSV),
  });
  await expect(dialog.getByLabel('Symbol', { exact: true })).toHaveValue('E2E');
  await dialog.getByLabel('Bar interval').selectOption('1d');
  const importButton = dialog.getByRole('button', { name: 'Import', exact: true });
  await expect(importButton).toBeDisabled();

  await dialog.getByRole('button', { name: 'Preview', exact: true }).click();
  const report = dialog.getByTestId('local-report');
  await expect(report).toContainText('2025-01-01');
  await expect(report).toContainText('2025-02-09');
  // A preview writes nothing.
  await expect(dialog.getByTestId('local-empty')).toBeVisible();

  await importButton.click();
  await expect(page.getByText(`Imported ${DAYS} bars into ${SYMBOL}`)).toBeVisible();
  const list = dialog.getByRole('list', { name: 'Imported data' });
  await expect(list).toContainText(SYMBOL);
  await expect(list).toContainText('2025-02-09');

  await dialog.getByRole('button', { name: `Open ${SYMBOL} on the chart` }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => window.chart.getState().symbol)).toBe(SYMBOL);
  await expect.poll(() => page.evaluate(() => window.chart.store.length)).toBe(DAYS);
  expect(await page.evaluate((n) => window.chart.store.close[n - 1], DAYS)).toBe(100 + DAYS);
  await expect(page.locator('.io-legend').first()).toContainText(SYMBOL);
  await expect(page.locator('.io-legend').first()).toContainText(`${100 + DAYS}`);

  await openChartSettings(page);
  await dialog.getByRole('tab', { name: 'Data source' }).click();
  await dialog.getByRole('tab', { name: 'Your files' }).click();
  await dialog.getByRole('button', { name: `Delete ${SYMBOL}` }).click();
  await page
    .getByRole('dialog', { name: 'Delete imported data?' })
    .getByRole('button', { name: 'Delete', exact: true })
    .click();
  await expect(page.getByText(`${SYMBOL} deleted`)).toBeVisible();
  await expect(dialog.getByTestId('local-empty')).toBeVisible();
  // The chart showing it reloaded: nothing of the deleted series is left on screen.
  await expect.poll(() => page.evaluate(() => window.chart.store.length)).toBe(0);

  expect(failures).toEqual([]);
});
