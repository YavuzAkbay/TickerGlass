/**
 * The e2e dev server must have no backend behind its `/api` proxy (playwright.config.ts).
 * Saves sent while a page closes escape the `page.route` mock; with a real backend there,
 * each test run would add its starter watchlists to the developer's own data.
 */
import { expect, test } from './fixtures';

test('requests that escape the mock reach no backend', async ({ page, baseURL }) => {
  test.skip(
    baseURL === `http://127.0.0.1:${process.env.E2E_DESKTOP_PORT || 47831}`,
    'the desktop config runs its own throw-away API',
  );
  // `page.request` is not intercepted by `page.route`, like a keepalive save on page close.
  const res = await page.request.get('/api/health');
  expect(res.status()).toBeGreaterThanOrEqual(500);
});
