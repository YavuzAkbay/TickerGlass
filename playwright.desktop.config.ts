import { defineConfig } from '@playwright/test';
import { resolve } from 'node:path';

/**
 * The e2e suite against the API's own origin in desktop mode: what the desktop app's webview
 * shows. The API serves the built web app (`WEB_DIST_DIR`, built with `VITE_E2E=1` so the test
 * hooks exist), checks Host and the `tg_desktop` cookie on every request, and the cookie comes
 * from `/__desktop_boot` in `e2e-desktop/global-setup.ts`.
 *
 *   VITE_E2E=1 pnpm --filter @tickerglass/web build
 *   pnpm exec playwright test -c playwright.desktop.config.ts      (needs `uv`; starts the API)
 *
 * `E2E_DESKTOP_PORT` moves the API. drawing-sweep imports engine sources through the Vite dev
 * server (`/@fs`), which a production bundle does not have, so it only runs in the normal config.
 */
const port = Number(process.env.E2E_DESKTOP_PORT) || 47831;
export const DESKTOP_ORIGIN = `http://127.0.0.1:${port}`;
/** A throw-away token for a throw-away API on loopback (>= 32 characters, cookie-safe). */
export const DESKTOP_TOKEN = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
export const DESKTOP_STATE = resolve('test-results/desktop-e2e/state.json');
const dbDir = resolve('test-results/desktop-e2e');

export default defineConfig({
  testDir: 'e2e',
  testIgnore: ['**/drawing-sweep.spec.ts'],
  timeout: 60_000,
  globalSetup: './e2e-desktop/global-setup.ts',
  use: {
    baseURL: DESKTOP_ORIGIN,
    viewport: { width: 1400, height: 800 },
    storageState: DESKTOP_STATE,
  },
  webServer: {
    // A fresh database per run; the API serves apps/web/dist.
    command: `rm -rf "${dbDir}/e2e.db" && mkdir -p "${dbDir}" && uv run --project api env XDG_CACHE_HOME="${dbDir}/cache" python -m tickerglass_api`,
    url: `${DESKTOP_ORIGIN}/api/health`,
    reuseExistingServer: false,
    timeout: 120_000,
    env: {
      TG_DESKTOP: '1',
      TG_DESKTOP_TOKEN: DESKTOP_TOKEN,
      API_HOST: '127.0.0.1',
      API_PORT: String(port),
      DATABASE_URL: `sqlite:///${dbDir}/e2e.db`,
      WEB_DIST_DIR: resolve('apps/web/dist'),
      // Everything else the API could write stays in the same throw-away folder (the market data
      // library's cache is moved by `XDG_CACHE_HOME` in the command, not here: uv would follow it
      // too); nothing touches the real user layout.
      BACKUP_DIR: `${dbDir}/backups`,
    },
  },
});
