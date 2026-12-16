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
import type { RrgFrame } from '../rrg/math';
import {
  DEFAULT_BENCHMARK,
  DEFAULT_RRG_FRAME,
  DEFAULT_TAIL,
  SOURCE_SECTORS,
  isRrgFrame,
  isRrgSource,
  normalizeBenchmark,
  parseHidden,
  parseTail,
  pruneRrg,
} from '../rrg/model';

export interface OverviewPrefs {
  universe: OverviewUniverseId;
  period: SectorPeriod;
  /** Rotation card: `sectors` or `list:<watchlist id>`. */
  rrgSource: string;
  rrgBenchmark: string;
  rrgFrame: RrgFrame;
  rrgTail: number;
  /** Hidden symbols of the rotation graph, per source. */
  rrgHidden: Record<string, string[]>;
}

interface PrefsState extends OverviewPrefs {
  setUniverse: (universe: OverviewUniverseId) => void;
  setPeriod: (period: SectorPeriod) => void;
  setRrgSource: (source: string) => void;
  setRrgBenchmark: (symbol: string) => void;
  setRrgFrame: (frame: RrgFrame) => void;
  setRrgTail: (tail: number) => void;
  /** Drop rotation state of watchlists that are gone (`listIds` are the live ones). */
  pruneRrg: (listIds: readonly string[]) => void;
  /** Hide or show one symbol of `source`. */
  toggleRrgHidden: (source: string, symbol: string) => void;
}

const DEFAULTS: OverviewPrefs = {
  universe: DEFAULT_OVERVIEW_UNIVERSE,
  period: DEFAULT_SECTOR_PERIOD,
  rrgSource: SOURCE_SECTORS,
  rrgBenchmark: DEFAULT_BENCHMARK,
  rrgFrame: DEFAULT_RRG_FRAME,
  rrgTail: DEFAULT_TAIL,
  rrgHidden: {},
};

/** Validate persisted prefs (v1 has no rotation fields); invalid fields fall back to the defaults. */
export function parseOverviewPrefs(v: unknown): OverviewPrefs {
  const out: OverviewPrefs = { ...DEFAULTS, rrgHidden: {} };
  if (!isObj(v)) return out;
  if (isOverviewUniverse(v.universe)) out.universe = v.universe;
  if (isSectorPeriod(v.period)) out.period = v.period;
  if (isRrgSource(v.rrgSource)) out.rrgSource = v.rrgSource;
  out.rrgBenchmark = normalizeBenchmark(v.rrgBenchmark) ?? DEFAULT_BENCHMARK;
  if (isRrgFrame(v.rrgFrame)) out.rrgFrame = v.rrgFrame;
  out.rrgTail = parseTail(v.rrgTail);
  out.rrgHidden = parseHidden(v.rrgHidden);
  return out;
}

/** Local to this browser (not synced). */
export const useOverviewPrefs = create<PrefsState>()(
  persist(
    (set, get) => ({
      ...DEFAULTS,
      setUniverse: (universe) => set({ universe }),
      setPeriod: (period) => set({ period }),
      setRrgSource: (rrgSource) => set({ rrgSource }),
      setRrgBenchmark: (symbol) => {
        const rrgBenchmark = normalizeBenchmark(symbol);
        if (rrgBenchmark) set({ rrgBenchmark });
      },
      setRrgFrame: (rrgFrame) => set({ rrgFrame }),
      setRrgTail: (tail) => set({ rrgTail: parseTail(tail) }),
      pruneRrg: (listIds) => {
        const s = get();
        const next = pruneRrg({ rrgSource: s.rrgSource, rrgHidden: s.rrgHidden }, listIds);
        if (next.rrgSource !== s.rrgSource || next.rrgHidden !== s.rrgHidden) set(next);
      },
      toggleRrgHidden: (source, symbol) =>
        set((s) => {
          const cur = s.rrgHidden[source] ?? [];
          const next = cur.includes(symbol) ? cur.filter((x) => x !== symbol) : [...cur, symbol];
          const { [source]: _drop, ...rest } = s.rrgHidden;
          return { rrgHidden: next.length ? { ...rest, [source]: next } : rest };
        }),
    }),
    {
      name: 'tickerglass-overview-prefs',
      // v1 (universe, period) is read as is: the rotation fields default.
      version: 2,
      migrate: (persisted) => persisted,
      partialize: (s) => ({
        universe: s.universe,
        period: s.period,
        rrgSource: s.rrgSource,
        rrgBenchmark: s.rrgBenchmark,
        rrgFrame: s.rrgFrame,
        rrgTail: s.rrgTail,
        rrgHidden: s.rrgHidden,
      }),
      merge: (persisted, current) => ({ ...current, ...parseOverviewPrefs(persisted) }),
    },
  ),
);
