/**
 * Trades the per-run desktop token for the `tg_desktop` cookie exactly as the desktop shell's
 * webview does (`GET /__desktop_boot?t=<token>`), and saves it as the storage state every test
 * starts from. See playwright.desktop.config.ts.
 */
import { request } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DESKTOP_ORIGIN, DESKTOP_STATE, DESKTOP_TOKEN } from '../playwright.desktop.config';

export default async function globalSetup() {
  const api = await request.newContext({ baseURL: DESKTOP_ORIGIN });
  // The redirect to `/` is not followed: only the Set-Cookie matters.
  const res = await api.get(`/__desktop_boot?t=${DESKTOP_TOKEN}`, { maxRedirects: 0 });
  if (res.status() !== 302 && res.status() !== 307) {
    throw new Error(`desktop boot answered ${res.status()} (is the API running in desktop mode?)`);
  }
  mkdirSync(dirname(DESKTOP_STATE), { recursive: true });
  await api.storageState({ path: DESKTOP_STATE });
  await api.dispose();
}
