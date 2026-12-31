/** Order book preferences. Grouping and trade size depend on the asset, so both are per symbol. */
import { create } from 'zustand';
import { persist } from 'zustand/middleware';

export type FlowView = 'book' | 'trades';
/** Symbols remembered; the oldest choice goes first. */
export const MAX_REMEMBERED = 50;

export interface FlowPrefs {
  view: FlowView;
  /** Price grouping by symbol; absent: automatic. */
  steps: Record<string, number>;
  /** Smallest trade shown, by symbol; absent: every trade. */
  minSizes: Record<string, number>;
  setView: (view: FlowView) => void;
  setStep: (symbol: string, step: number | null) => void;
  setMinSize: (symbol: string, size: number) => void;
}

function put(map: Record<string, number>, key: string, value: number | null) {
  const { [key]: _, ...rest } = map;
  if (value === null || !(value > 0)) return rest;
  const out = Object.entries(rest).slice(-(MAX_REMEMBERED - 1));
  return Object.fromEntries([...out, [key, value]]);
}

export const useFlowPrefs = create<FlowPrefs>()(
  persist(
    (set) => ({
      view: 'book',
      steps: {},
      minSizes: {},
      setView: (view) => set({ view }),
      setStep: (symbol, step) => set((s) => ({ steps: put(s.steps, symbol, step) })),
      setMinSize: (symbol, size) => set((s) => ({ minSizes: put(s.minSizes, symbol, size) })),
    }),
    { name: 'tickerglass-orderflow', version: 1 },
  ),
);
