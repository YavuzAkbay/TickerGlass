import { isDesktop } from './index';

/** Remove every service worker registration. */
export async function unregisterServiceWorkers(): Promise<void> {
  try {
    const regs = await navigator.serviceWorker.getRegistrations();
    await Promise.all(regs.map((r) => r.unregister()));
  } catch (err) {
    console.warn('could not unregister service workers', err);
  }
}

/**
 * PWA installability (docs/self-hosting.md): the shell worker registers in production only; the
 * app works unchanged without it. The desktop app is already an app and serves its files from
 * the local API, so there it registers nothing and drops any old worker.
 */
export function setupServiceWorker(prod: boolean): void {
  if (!('serviceWorker' in navigator)) return;
  if (isDesktop()) {
    void unregisterServiceWorkers();
    return;
  }
  if (!prod) return;
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').catch(() => {
      // Best-effort: installability fails silently (e.g. no HTTPS), nothing breaks.
    });
  });
}
