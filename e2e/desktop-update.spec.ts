import { expect, test } from './fixtures';

/** Stands in for the desktop shell: the marker it sets and the commands it answers. */
async function fakeShell(page: import('@playwright/test').Page) {
  await page.addInitScript(() => {
    const calls: string[] = [];
    Object.assign(window, {
      calls,
      __TICKERGLASS_DESKTOP__: { version: '0.6.0', platform: 'macos', mode: 'local' },
      __TAURI_INTERNALS__: {
        transformCallback: () => 1,
        unregisterCallback: () => undefined,
        invoke: (cmd: string) => {
          calls.push(cmd);
          if (cmd === 'check_update')
            return Promise.resolve({
              status: 'available',
              version: '9.9.0',
              notes: 'Better charts',
            });
          if (cmd === 'install_update') return Promise.reject('disk full');
          return Promise.resolve(null);
        },
      },
    });
  });
}

test('the desktop app offers a new version in a window', async ({ page }) => {
  await fakeShell(page);
  await page.goto('/?feed=synthetic');
  const dialog = page.getByRole('dialog', { name: 'Update available' });
  await expect(dialog).toBeVisible({ timeout: 20_000 });
  await expect(dialog).toContainText('TickerGlass 9.9.0');
  await expect(dialog).toContainText('Better charts');
  await expect(dialog.getByRole('link')).toHaveAttribute('href', /releases\/tag\/v9\.9\.0$/);

  await dialog.getByRole('button', { name: 'Install and restart' }).click();
  await expect(dialog.getByRole('alert')).toContainText('disk full');
  await dialog.getByRole('button', { name: 'Later' }).click();
  await expect(dialog).toHaveCount(0);

  // "Later" holds across a restart of the app.
  await page.reload();
  await page.waitForFunction(() =>
    (window as unknown as { calls: string[] }).calls.includes('check_update'),
  );
  await page.waitForTimeout(300);
  await expect(dialog).toHaveCount(0);
});
