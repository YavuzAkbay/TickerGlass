import { defineConfig } from '@playwright/test';

// Not Vite's default 5173: a dev server running there is proxied to the developer's real backend.
// `E2E_PORT` moves the server when this port is taken by another app.
const port = Number(process.env.E2E_PORT) || 5183;
const origin = `http://127.0.0.1:${port}`;

export default defineConfig({
  testDir: 'e2e',
  timeout: 60_000,
  use: { baseURL: origin, viewport: { width: 1400, height: 800 } },
  webServer: {
    command: `pnpm --filter @tickerglass/web dev --host 127.0.0.1 --port ${port} --strictPort`,
    url: origin,
    // Always our own server. Saves sent while a page closes (`keepalive`) escape `page.route`, so
    // the mock in e2e/persistence.ts cannot stop them: the proxy must have no backend to reach.
    // Port 9 (discard) has no listener.
    reuseExistingServer: false,
    env: { API_URL: 'http://127.0.0.1:9' },
  },
});
