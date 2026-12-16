import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import { isObj } from '../persist/net';
import {
  DEFAULT_OVERVIEW_UNIVERSE,
  DEFAULT_SECTOR_PERIOD,
  isOverviewUniverse,
  isSectorPeriod,
  type OverviewUniverseId,
  type SectorPeriod,
} from './model';

export interface OverviewPrefs {
  universe: OverviewUniverseId;
  period: SectorPeriod;
}

interface PrefsState extends OverviewPrefs {
  setUniverse: (universe: OverviewUniverseId) => void;
  setPeriod: (period: SectorPeriod) => void;
}

/** Validate persisted prefs; invalid fields fall back to the defaults. */
export function parseOverviewPrefs(v: unknown): OverviewPrefs {
  const out: OverviewPrefs = { universe: DEFAULT_OVERVIEW_UNIVERSE, period: DEFAULT_SECTOR_PERIOD };
  if (!isObj(v)) return out;
  if (isOverviewUniverse(v.universe)) out.universe = v.universe;
  if (isSectorPeriod(v.period)) out.period = v.period;
  return out;
}

/** Local to this browser (not synced). */
export const useOverviewPrefs = create<PrefsState>()(
  persist(
    (set) => ({
      universe: DEFAULT_OVERVIEW_UNIVERSE,
      period: DEFAULT_SECTOR_PERIOD,
      setUniverse: (universe) => set({ universe }),
      setPeriod: (period) => set({ period }),
    }),
    {
      name: 'tickerglass-overview-prefs',
      version: 1,
      partialize: (s) => ({ universe: s.universe, period: s.period }),
      merge: (persisted, current) => ({ ...current, ...parseOverviewPrefs(persisted) }),
    },
  ),
);
