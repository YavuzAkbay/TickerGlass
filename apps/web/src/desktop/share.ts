import { isDesktop } from './index';

/**
 * Public origin for share links made in the desktop app (e.g. `https://app.example/`), or null
 * while there is none: the local `127.0.0.1` address means nothing to the person who gets the
 * link. Changing this one constant turns desktop share links on.
 */
export const DESKTOP_SHARE_ORIGIN: string | null = null;

/**
 * Origin for share links. Browser: `location.origin`. Desktop: `DESKTOP_SHARE_ORIGIN`, or null
 * (no link; the share dialog offers the code and the file instead).
 */
export function shareOrigin(): string | null {
  if (isDesktop()) return DESKTOP_SHARE_ORIGIN;
  return typeof location === 'undefined' ? '' : location.origin;
}
