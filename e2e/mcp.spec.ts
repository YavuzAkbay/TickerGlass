/** Settings → MCP: the server's switch. */
import { expect, openChartSettings, test } from './fixtures';

test('MCP is turned on and off in the app; a refusal leaves the switch alone', async ({ page }) => {
  let enabled = false;
  let refuse = false;
  await page.route('**/api/me/mcp-tokens', (route) => route.fulfill({ json: [] }));
  await page.route('**/api/server/mcp', (route) => {
    if (route.request().method() === 'PUT') {
      if (refuse) return route.fulfill({ status: 500, json: { detail: 'database is locked' } });
      enabled = (route.request().postDataJSON() as { enabled: boolean }).enabled;
    }
    return route.fulfill({ json: { enabled } });
  });
  await page.goto('/?feed=synthetic');
  await page.waitForFunction(() => window.chart?.store.length > 0);
  await openChartSettings(page);
  const dialog = page.getByRole('dialog', { name: 'Settings' });
  await dialog.getByRole('tab', { name: 'MCP' }).click();
  const toggle = dialog.getByRole('switch', { name: 'Let AI clients connect' });
  await expect(toggle).not.toBeChecked();
  await expect(dialog.getByText('Off. Turn on to connect a client.')).toBeVisible();
  await toggle.click();
  await expect(toggle).toBeChecked();
  expect(enabled).toBe(true);
  refuse = true;
  await toggle.click();
  await expect(page.getByText('Could not change it: database is locked')).toBeVisible();
  await expect(toggle).toBeChecked();
});
