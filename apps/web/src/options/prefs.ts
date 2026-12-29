/** Options panel choices and the chart band switch (persisted locally; the expiry is not). */
import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import { isObj } from '../persist/net';

/** What the chain's columns show beside the strike. */
export const OPT_COLS = ['quotes', 'activity', 'last'] as const;
export type OptCols = (typeof OPT_COLS)[number];

export const OPT_SIDES = ['both', 'calls', 'puts'] as const;
export type OptSide = (typeof OPT_SIDES)[number];

export interface OptionsPrefs {
  cols: OptCols;
  /** The IV smile block under the chain is open. */
  smile: boolean;
  /** Chain columns: both sides, or only calls / puts. */
  side: OptSide;
  /** Draw the expected-move range of the chosen expiry on the chart. */
  showMove: boolean;
}

export const DEFAULT_OPTIONS_PREFS: OptionsPrefs = {
  cols: 'quotes',
  smile: false,
  side: 'both',
  showMove: false,
};

/** Validate a stored value; invalid fields are left out. */
export function parseOptionsPrefs(v: unknown): Partial<OptionsPrefs> {
  const out: Partial<OptionsPrefs> = {};
  if (!isObj(v)) return out;
  const cols = OPT_COLS.find((x) => x === v.cols);
  if (cols) out.cols = cols;
  if (typeof v.smile === 'boolean') out.smile = v.smile;
  // Earlier versions had tabs; someone who left it on the smile finds it open.
  else if (v.tab === 'smile') out.smile = true;
  const side = OPT_SIDES.find((x) => x === v.side);
  if (side) out.side = side;
  if (typeof v.showMove === 'boolean') out.showMove = v.showMove;
  return out;
}

/** The expiry the user picked, with the symbol it was picked for (another symbol lists other dates). */
export interface ExpiryPick {
  symbol: string;
  expiry: string;
}

interface PrefsState extends OptionsPrefs {
  pick: ExpiryPick | null;
  set: (patch: Partial<OptionsPrefs>) => void;
  setExpiry: (symbol: string, expiry: string | null) => void;
}

const persisted = (s: OptionsPrefs): OptionsPrefs => ({
  cols: s.cols,
  smile: s.smile,
  side: s.side,
  showMove: s.showMove,
});

export const useOptionsPrefs = create<PrefsState>()(
  persist<PrefsState, [], [], OptionsPrefs>(
    (set) => ({
      ...DEFAULT_OPTIONS_PREFS,
      pick: null,
      set: (patch) => set(parseOptionsPrefs({ ...patch })),
      setExpiry: (symbol, expiry) => set({ pick: expiry ? { symbol, expiry } : null }),
    }),
    {
      name: 'tickerglass-options-prefs',
      version: 1,
      partialize: persisted,
      merge: (stored, current) => ({ ...current, ...parseOptionsPrefs(stored) }),
    },
  ),
);

const same = (a: string, b: string): boolean => a.toUpperCase() === b.toUpperCase();

/** The picked expiry for `symbol`, if the pick was made for it. */
export function pickedExpiry(pick: ExpiryPick | null, symbol: string): string | undefined {
  return pick && same(pick.symbol, symbol) ? pick.expiry : undefined;
}
