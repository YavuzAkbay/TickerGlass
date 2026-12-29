import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import { isObj } from '../persist/net';
import { isHotlistKind, type HotlistKind } from './kinds';

/** What the movers list shows: the top gainers and losers together, or one hotlist. */
export type MoversKind = 'leaders' | HotlistKind;

export const isMoversKind = (v: unknown): v is MoversKind => v === 'leaders' || isHotlistKind(v);

export interface HotlistPrefs {
  kind: MoversKind;
  /** Chosen universe id; null follows the page's universe. */
  universe: string | null;
}

interface PrefsState extends HotlistPrefs {
  setKind: (kind: MoversKind) => void;
  setUniverse: (universe: string | null) => void;
}

/** Validate persisted prefs; invalid fields fall back to the defaults. */
export function parseHotlistPrefs(v: unknown): HotlistPrefs {
  const out: HotlistPrefs = { kind: 'leaders', universe: null };
  if (!isObj(v)) return out;
  if (isMoversKind(v.kind)) out.kind = v.kind;
  if (typeof v.universe === 'string' && v.universe.length > 0 && v.universe.length <= 64)
    out.universe = v.universe;
  return out;
}

/** Local to this browser (not synced). */
export const useHotlistPrefs = create<PrefsState>()(
  persist(
    (set) => ({
      kind: 'leaders',
      universe: null,
      setKind: (kind) => set({ kind }),
      setUniverse: (universe) => set({ universe }),
    }),
    {
      name: 'tickerglass-hotlist-prefs',
      version: 1,
      partialize: (s) => ({ kind: s.kind, universe: s.universe }),
      merge: (persisted, current) => ({ ...current, ...parseHotlistPrefs(persisted) }),
    },
  ),
);
