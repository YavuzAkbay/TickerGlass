import { create } from 'zustand';

export const FUND_TABS = ['statements', 'valuation', 'peers'] as const;
export type FundTab = (typeof FUND_TABS)[number];

export const STATEMENT_KINDS = ['income', 'balance', 'cashflow'] as const;
export type StatementKind = (typeof STATEMENT_KINDS)[number];

export const BASES = ['annual', 'quarterly'] as const;
export type Basis = (typeof BASES)[number];

interface FundamentalsPrefs {
  tab: FundTab;
  statement: StatementKind;
  basis: Basis;
  /** Statements: every row the provider returned, not just the key line items. */
  showAll: boolean;
  setTab: (tab: FundTab) => void;
  setStatement: (statement: StatementKind) => void;
  setBasis: (basis: Basis) => void;
  setShowAll: (showAll: boolean) => void;
}

/** Fundamentals view choices; kept while the panel is closed, not saved. */
export const useFundamentalsPrefs = create<FundamentalsPrefs>((set) => ({
  tab: 'statements',
  statement: 'income',
  basis: 'annual',
  showAll: false,
  setTab: (tab) => set({ tab }),
  setStatement: (statement) => set({ statement }),
  setBasis: (basis) => set({ basis }),
  setShowAll: (showAll) => set({ showAll }),
}));
