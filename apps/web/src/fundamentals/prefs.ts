import { create } from 'zustand';

export const BASES = ['annual', 'quarterly'] as const;
export type Basis = (typeof BASES)[number];

export type StatementKind = 'income' | 'balance' | 'cashflow';

interface FundamentalsPrefs {
  basis: Basis;
  /** Statements: every row the provider returned, not just the key line items. */
  showAll: boolean;
  setBasis: (basis: Basis) => void;
  setShowAll: (showAll: boolean) => void;
}

/** Fundamentals view choices; kept while the panel is closed, not saved. */
export const useFundamentalsPrefs = create<FundamentalsPrefs>((set) => ({
  basis: 'annual',
  showAll: false,
  setBasis: (basis) => set({ basis }),
  setShowAll: (showAll) => set({ showAll }),
}));
