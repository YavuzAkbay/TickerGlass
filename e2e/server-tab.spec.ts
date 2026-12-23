/** Settings → Server: the section picker, and what survives switching sections. */
import type { Page } from '@playwright/test';
import { expect, openChartSettings, test } from './fixtures';

const file = (i: number) => ({
  target: 'local',
  name: `b${i}.db.gz`,
  size: 1024 * i,
  createdAt: `2026-12-1${i}T02:30:00Z`,
  encrypted: false,
});

const ARCHIVE = { enabled: true, rows: 0, maxRows: 100, full: false, series: [] };

const BACKUPS = {
  supported: true,
  enabled: true,
  config: {
    enabled: true,
    problem: null,
    local: true,
    folder: null,
    standardFolder: '/data/backups',
    s3: null,
  },
  schedule: { at: '03:30', tz: 'UTC', next: '2026-12-24T03:30:00Z' },
  retention: { daily: 7, weekly: 4, monthly: 6 },
  encrypted: false,
  includeCache: false,
  targets: [{ kind: 'local', label: '/data/backups', configured: true, warning: 'same disk' }],
  files: [1, 2, 3, 4, 5, 6, 7].map(file),
};

/** `saved` collects what is sent to the archive's settings. */
async function openServer(page: Page, archive = ARCHIVE, saved: unknown[] = []) {
  await page.route('**/api/server/status', (route) =>
    route.fulfill({
      json: {
        version: '9.9.9',
        uptimeSeconds: 7200,
        provider: { id: 'yahoo', name: 'Yahoo Finance', configured: true, cacheSource: 'yahoo' },
        alertsService: { online: true, version: '9.9.9' },
        database: { kind: 'sqlite', sizeBytes: 1024 },
        counts: { bars: 1234567, series: 3 },
        auth: { enabled: false },
      },
    }),
  );
  let state = archive;
  await page.route('**/api/server/archive', (route) => {
    if (route.request().method() === 'PUT') {
      const change = route.request().postDataJSON() as Partial<typeof ARCHIVE>;
      saved.push(change);
      state = { ...state, ...change };
    }
    return route.fulfill({ json: state });
  });
  await page.route('**/api/sec/config', (route) =>
    route.fulfill({
      json: { userAgent: null, source: 'none', configured: false, locked: false },
    }),
  );
  await page.route('**/api/backups', (route) => route.fulfill({ json: BACKUPS }));
  await page.goto('/?feed=synthetic');
  await page.waitForFunction(() => window.chart?.store.length > 0);
  await openChartSettings(page);
  const dialog = page.getByRole('dialog', { name: 'Settings' });
  await dialog.getByRole('tab', { name: 'Server' }).click();
  return dialog;
}

test('one section at a time; typed text survives a switch; arrow keys move', async ({ page }) => {
  const dialog = await openServer(page);
  await expect(dialog.getByText('TickerGlass 9.9.9')).toBeVisible();
  await expect(dialog.getByText('1,234,567 · 3 series')).toBeVisible();
  await expect(dialog.getByLabel('User-Agent')).toBeHidden();

  await dialog.getByRole('tab', { name: 'SEC EDGAR' }).click();
  await expect(dialog.getByText('TickerGlass 9.9.9')).toBeHidden();
  await dialog.getByLabel('User-Agent').fill('half typed');
  await dialog.getByRole('tab', { name: 'SEC EDGAR' }).press('ArrowRight');
  await expect(dialog.getByRole('tab', { name: 'History archive' })).toBeFocused();
  await expect(dialog.getByText('No bars archived yet.')).toBeVisible();
  await dialog.getByRole('tab', { name: 'SEC EDGAR' }).click();
  await expect(dialog.getByLabel('User-Agent')).toHaveValue('half typed');
});

test('backups: the newest five first, the rest on request', async ({ page }) => {
  const dialog = await openServer(page);
  await dialog.getByRole('tab', { name: 'Backups' }).click();
  const restore = dialog.getByRole('button', { name: 'Restore', exact: true });
  await expect(restore).toHaveCount(5);
  await dialog.getByRole('button', { name: 'Show all 7' }).click();
  await expect(restore).toHaveCount(7);
  await dialog.getByRole('button', { name: 'Show fewer' }).click();
  await expect(restore).toHaveCount(5);
});

test('history archive: switched on and resized in the app', async ({ page }) => {
  const saved: unknown[] = [];
  const off = { ...ARCHIVE, enabled: false, maxRows: 20_000_000 };
  const dialog = await openServer(page, off, saved);
  await dialog.getByRole('tab', { name: 'History archive' }).click();
  const toggle = dialog.getByRole('switch', { name: 'History archive' });
  await expect(toggle).not.toBeChecked();
  await toggle.click();
  await expect(toggle).toBeChecked();
  await dialog.getByLabel('Size limit').selectOption({ label: '50 million bars (about 4 GB)' });
  await expect.poll(() => saved).toEqual([{ enabled: true }, { maxRows: 50_000_000 }]);
});

test('backups: switched on with one click, then set up in the app', async ({ page }) => {
  const dialog = await openServer(page);
  const saved: Record<string, unknown>[] = [];
  let runs = 0;
  let refuse = false;
  let state = {
    ...BACKUPS,
    enabled: false,
    config: { ...BACKUPS.config, enabled: false, local: false },
    files: [] as unknown[],
    last: null as unknown,
  };
  await page.route('**/api/backups', (route) => route.fulfill({ json: state }));
  await page.route('**/api/backups/run', (route) => {
    runs++;
    state = { ...state, last: { id: 1, status: 'ok', finishedAt: '2026-12-23T12:00:00Z' } };
    return route.fulfill({ status: 202, json: { runId: 1 } });
  });
  await page.route('**/api/backups/runs/1', (route) => route.fulfill({ json: state.last }));
  await page.route('**/api/backups/config', (route) => {
    const change = route.request().postDataJSON() as Record<string, unknown>;
    if (refuse)
      return route.fulfill({ status: 422, json: { detail: 'there is no bucket with this name' } });
    saved.push(change);
    state = {
      ...state,
      enabled: true,
      config: { ...state.config, enabled: true, local: true },
      encrypted: state.encrypted || 'password' in change,
    };
    return route.fulfill({ json: state });
  });
  // The dialog is opened again to read the state above.
  await page.keyboard.press('Escape');
  await openChartSettings(page);
  await dialog.getByRole('tab', { name: 'Server' }).click();
  await dialog.getByRole('tab', { name: 'Backups' }).click();
  await expect(dialog.getByText('When, where and how')).toBeHidden();

  await dialog.getByRole('switch', { name: 'Automatic backups' }).click();
  await expect(dialog.getByText('When, where and how')).toBeVisible();
  await expect.poll(() => runs).toBe(1); // the first copy right away
  expect(saved[0]).toMatchObject({ enabled: true });
  await expect(dialog.getByText('Last backup: succeeded')).toBeVisible();

  await dialog.getByLabel('Keep backups for').selectOption({ label: 'About 1 year' });
  await expect.poll(() => saved.at(-1)).toEqual({ keepDaily: 14, keepWeekly: 8, keepMonthly: 12 });
  await expect(dialog.getByRole('switch', { name: 'On this computer or server' })).toBeDisabled();

  await dialog.getByRole('button', { name: 'Set password' }).click();
  await dialog.getByLabel('New password').fill('long enough password');
  await dialog.getByLabel('Repeat password').fill('something else');
  await dialog.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(dialog.getByText('The two passwords are not the same.')).toBeVisible();
  await dialog.getByLabel('Repeat password').fill('long enough password');
  await dialog.getByRole('button', { name: 'Save', exact: true }).click();
  await expect.poll(() => saved.at(-1)).toEqual({ password: 'long enough password' });
  await expect(dialog.getByLabel('New password')).toBeHidden();

  // Refused: the reason is shown and what was typed stays.
  refuse = true;
  await dialog.getByRole('button', { name: 'Set up' }).click();
  await dialog.getByLabel('Address (endpoint)').fill('https://s3.example.com');
  await dialog.getByLabel('Bucket').fill('tg');
  await dialog.getByLabel('Access key').fill('key');
  await dialog.getByLabel('Secret key').fill('secret');
  await dialog.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByText('Not saved: there is no bucket with this name')).toBeVisible();
  await expect(dialog.getByLabel('Bucket')).toHaveValue('tg');
});

test('backups: restore, restart now, and the page comes back by itself', async ({ page }) => {
  const dialog = await openServer(page);
  let boot = 'old';
  let pending: unknown = null;
  await page.route('**/api/backups', (route) =>
    route.fulfill({ json: { ...BACKUPS, canRestart: true, pending } }),
  );
  await page.route('**/api/backups/restore', (route) => {
    pending = { source: 'local:b7.db.gz', stagedAt: '2026-12-23T12:00:00Z', revision: 'abc' };
    return route.fulfill({ json: { pending } });
  });
  await page.route('**/api/server/restart', (route) => {
    pending = null;
    setTimeout(() => (boot = 'new'), 1200);
    return route.fulfill({ status: 202, json: { boot } });
  });
  let down = 1;
  await page.route('**/api/health/ready', (route) =>
    down-- > 0
      ? route.fulfill({ status: 502, body: '' })
      : route.fulfill({ json: { status: 'ok' }, headers: { 'X-TickerGlass-Boot': boot } }),
  );
  await page.keyboard.press('Escape');
  await openChartSettings(page);
  await dialog.getByRole('tab', { name: 'Server' }).click();
  await dialog.getByRole('tab', { name: 'Backups' }).click();
  await dialog.getByRole('button', { name: 'Restore', exact: true }).first().click();
  const confirm = page.getByRole('dialog', { name: 'Restore this backup?' });
  await confirm.getByRole('button', { name: 'Restore' }).click();
  await dialog.getByRole('button', { name: 'Restart now' }).click();
  const reloaded = page.waitForEvent('load');
  await page
    .getByRole('dialog', { name: 'Restart and restore?' })
    .getByRole('button', { name: 'Restart now' })
    .click();
  await expect(dialog.getByRole('button', { name: 'Restarting…' })).toBeDisabled();
  await reloaded;
  expect(boot).toBe('new');
});
