/**
 * "Depth on chart": the resting orders of the live book drawn at the right edge of the
 * price pane, on every chart. Off until switched on; remembered in this browser.
 */
import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import { isObj } from '../persist/net';

export interface DepthPrefs {
  onChart: boolean;
  setOnChart: (onChart: boolean) => void;
  toggle: () => void;
}

export const useDepthPrefs = create<DepthPrefs>()(
  persist<DepthPrefs, [], [], Pick<DepthPrefs, 'onChart'>>(
    (set) => ({
      onChart: false,
      setOnChart: (onChart) => set({ onChart }),
      toggle: () => set((s) => ({ onChart: !s.onChart })),
    }),
    {
      name: 'tickerglass-depth-on-chart',
      version: 1,
      partialize: (s) => ({ onChart: s.onChart }),
      merge: (stored, current) => ({
        ...current,
        onChart: isObj(stored) && stored.onChart === true,
      }),
    },
  ),
);
