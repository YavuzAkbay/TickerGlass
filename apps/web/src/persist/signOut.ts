/**
 * Sign-out and data import: the browser's cache is cleared afterwards, so whatever the server
 * does not have yet would be gone for good. Save it first, and see what is left.
 */
import type { Persistence } from './bootstrap';
import { useLayoutStatus } from './layouts';
import { useNotesStore } from './notes';
import { chartTemplates, indicatorTemplates } from './templateCache';

type Saving = Pick<
  Persistence,
  'flushAll' | 'drawings' | 'watchlists' | 'settings' | 'drawingTemplates'
>;

/** Changes only this browser has. */
export function hasUnsavedWork(p: Saving): boolean {
  return (
    p.drawings.hasPending ||
    useLayoutStatus.getState().dirty ||
    Object.values(useNotesStore.getState().notes).some((n) => n.dirty) ||
    p.watchlists.hasPending() ||
    p.settings.dirty.size > 0 ||
    p.drawingTemplates.dirty ||
    indicatorTemplates.hasPending() ||
    chartTemplates.hasPending()
  );
}

/** Save what is pending. False: something could not be saved. */
export async function saveEverything(p: Saving): Promise<boolean> {
  await Promise.allSettled([p.flushAll(), indicatorTemplates.sync(), chartTemplates.sync()]);
  return !hasUnsavedWork(p);
}

/** Save what is pending. False: something is still unsaved and the user keeps it. */
export async function saveBeforeSignOut(
  p: Saving | null,
  confirmDiscard: () => Promise<boolean>,
): Promise<boolean> {
  if (!p) return true;
  return (await saveEverything(p)) || confirmDiscard();
}
