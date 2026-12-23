/** What the Digest panel shares with the rest of the app: its tab, the "new digest" mark on the
 * rail, and a signal between the panel and Settings → Digest. */
import { create } from 'zustand';
import { getDigestHistory, type DigestEntry } from '../api/digest';

export type DigestPanelTab = 'read' | 'schedule';

/** The panel's own state, kept while it is closed. */
export const useDigestPanel = create<{ tab: DigestPanelTab }>()(() => ({ tab: 'read' }));

/** Bumped when a digest was saved, sent or received; `by` is the `useDigest` that did it. */
export const useDigestChanges = create<{ seq: number; by: string | null }>()(() => ({
  seq: 0,
  by: null,
}));
export function digestChanged(by: string | null): void {
  useDigestChanges.setState((s) => ({ seq: s.seq + 1, by }));
}

const SEEN_KEY = 'tickerglass-digest-seen';
export const DIGEST_POLL_MS = 5 * 60_000;

/** `latest`: when the newest digest was made. A digest sent again keeps its id, so the time is
 * what tells a new one. */
export const useDigestUnread = create<{ latest: string | null; unread: boolean }>()(() => ({
  latest: null,
  unread: false,
}));

function readSeen(): string | null {
  try {
    return localStorage.getItem(SEEN_KEY);
  } catch {
    return null;
  }
}
function writeSeen(at: string): void {
  try {
    localStorage.setItem(SEEN_KEY, at);
  } catch {
    // Private mode: the mark only lasts for this page.
  }
}

/** Take in the newest stored digest. On a browser's first visit it counts as seen. */
export function noteLatest(entry: Pick<DigestEntry, 'createdAt' | 'status'> | undefined): void {
  const at = entry && entry.status !== 'empty' ? entry.createdAt : null;
  const seen = readSeen();
  if (seen === null) writeSeen(at ?? '');
  const before = useDigestUnread.getState().latest;
  useDigestUnread.setState({
    latest: at,
    unread: at !== null && seen !== null && Date.parse(at) > (Date.parse(seen) || 0),
  });
  if (at !== null && before !== null && at !== before) digestChanged(null);
}

/** The digests are on screen. */
export function markDigestsSeen(entry: Pick<DigestEntry, 'createdAt'> | undefined): void {
  if (!entry) return;
  if (Date.parse(entry.createdAt) > (Date.parse(readSeen() ?? '') || 0)) writeSeen(entry.createdAt);
  useDigestUnread.setState({ unread: false });
}

/** Look for a new digest now, when the page is shown again, and every few minutes. */
export function startDigestWatch(): () => void {
  let stopped = false;
  const check = () => {
    if (document.visibilityState !== 'visible') return;
    getDigestHistory(1).then(
      (rows) => {
        if (!stopped) noteLatest(rows[0]);
      },
      () => undefined, // offline: the next round tries again
    );
  };
  check();
  const timer = setInterval(check, DIGEST_POLL_MS);
  document.addEventListener('visibilitychange', check);
  return () => {
    stopped = true;
    clearInterval(timer);
    document.removeEventListener('visibilitychange', check);
  };
}
