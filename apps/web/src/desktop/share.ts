import { isLocalDesktop } from './index';

/**
 * Public origin for share links made in the local desktop app (e.g. `https://app.example/`), or
 * null while there is none: the local `127.0.0.1` address means nothing to the person who gets
 * the link. Changing this one constant turns local desktop share links on. Not used when the
 * desktop app shows a remote server: that server's own address is a real link.
 */
export const DESKTOP_SHARE_ORIGIN: string | null = null;

/**
 * Origin for share links. Browser and desktop in remote mode: `location.origin` (the server's
 * address). Local desktop: `DESKTOP_SHARE_ORIGIN`, or null (no link; the share dialog offers
 * the code and the file instead).
 */
export function shareOrigin(): string | null {
  if (isLocalDesktop()) return DESKTOP_SHARE_ORIGIN;
  return typeof location === 'undefined' ? '' : location.origin;
}
