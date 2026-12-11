/**
 * Window shortcuts of the desktop app on Windows and Linux. macOS has an app menu that carries
 * them (⌘, ⌘R ⌘+ ⌘- ⌘0); the other platforms have no menu bar, so the page catches the keys
 * and asks the shell (`view_action`, view changes only) to act.
 */
import { desktopInfo } from './index';

export type ViewAction =
  'zoom-in' | 'zoom-out' | 'zoom-reset' | 'reload' | 'settings' | 'fullscreen';

type KeyLike = Pick<KeyboardEvent, 'key' | 'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey'>;

/** The action a key press asks for, or null when it is not a window shortcut. */
export function shortcutAction(e: KeyLike): ViewAction | null {
  if (e.metaKey || e.altKey) return null;
  if (!e.ctrlKey) {
    if (e.shiftKey) return null;
    if (e.key === 'F5') return 'reload';
    if (e.key === 'F11') return 'fullscreen';
    return null;
  }
  switch (e.key) {
    case '=':
    case '+':
      return 'zoom-in';
    case '-':
    case '_':
      return 'zoom-out';
    case '0':
      return e.shiftKey ? null : 'zoom-reset';
    case 'r':
    case 'R':
      return e.shiftKey ? null : 'reload';
    case ',':
      return e.shiftKey ? null : 'settings';
    default:
      return null;
  }
}

let installed = false;

/** Installs the key handler (once) in the Windows and Linux desktop app; elsewhere nothing. */
export function setupShortcuts(): void {
  const info = desktopInfo();
  if (installed || !info || info.platform === 'macos') return;
  installed = true;
  window.addEventListener(
    'keydown',
    (e) => {
      const action = shortcutAction(e);
      if (!action) return;
      // Also keeps WebView2's own zoom/reload from running next to ours.
      e.preventDefault();
      e.stopPropagation();
      void import('@tauri-apps/api/core')
        .then(({ invoke }) => invoke('view_action', { action }))
        .catch((err: unknown) => console.warn('desktop shortcut failed', err));
    },
    { capture: true },
  );
}
