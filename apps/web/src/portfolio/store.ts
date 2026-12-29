/**
 * Portfolio panel state: portfolios, the active one's transactions and journal, and the UI bits
 * that survive tab switches. Writes go to the API first and the response replaces the local row,
 * so the store never holds data the server rejected. Actions throw `ApiError`; callers show it.
 */
import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import { errorMessage } from '../api/client';
import * as api from '../api/portfolio';
import type {
  ImportResult,
  JournalEntry,
  JournalIn,
  Portfolio,
  PortfolioIn,
  Transaction,
} from '../api/portfolio';
import type { TxIn } from '@tickerglass/portfolio';
import { DIMENSIONS, type Dimension } from './allocation';
import { HOLDINGS_SORTS, type HoldingsSort } from './model';
import type { RangeId } from './range';
import type { RebalanceDraft } from './rebalanceInputs';
import { toast } from '../ui/Toast';
import { emptyForm, formFromTransaction, type TxFormState } from './txForm';
import type { TermSplit, TxKind } from '@tickerglass/portfolio';

export type PortfolioTab =
  'holdings' | 'income' | 'activity' | 'performance' | 'analysis' | 'journal';
export const ANALYSIS_SECTIONS = ['allocation', 'correlation', 'rebalance', 'gains'] as const;
export type AnalysisSection = (typeof ANALYSIS_SECTIONS)[number];
export const TERM_SPLITS = ['1y', 'none'] as const;

/** Last valid day of a month in a leap year, so 29 Feb stays selectable. */
export const maxDayOf = (month: number): number => new Date(2024, month, 0).getDate();

export const INCOME_VIEWS = ['month', 'year'] as const;
export type IncomeView = (typeof INCOME_VIEWS)[number];
export const REBALANCE_MODES = ['full', 'cash'] as const;
export type RebalanceMode = (typeof REBALANCE_MODES)[number];

/**
 * The tab id read back from storage: the old `allocation` tab became Analysis, Income left
 * Analysis for its own tab, and anything unknown is Holdings.
 */
export function restoreTab(v: unknown, analysisSection?: unknown): PortfolioTab {
  if (v === 'analysis' && analysisSection === 'income') return 'income';
  if (v === 'allocation') return 'analysis';
  return PORTFOLIO_TABS.includes(v as PortfolioTab) ? (v as PortfolioTab) : 'holdings';
}

export const PORTFOLIO_TABS: readonly PortfolioTab[] = [
  'holdings',
  'income',
  'activity',
  'performance',
  'analysis',
  'journal',
];

/** "Log trade for current symbol": consumed by the panel once a portfolio is open. */
export interface PendingTrade {
  symbol: string;
  symbolCurrency: string | null;
  last: number | null;
}

type Status = 'idle' | 'loading' | 'ready' | 'error';

/** The open transaction form: shared by every tab, row menu and the quick-trade line. */
export interface Composer {
  /** Row being edited; null adds a new one. */
  editing: Transaction | null;
  form: TxFormState;
  /** Called with the new row after a successful add (not for edits); once per opening. */
  onCreated?: (tx: Transaction) => void;
}

interface PortfolioState {
  portfolios: Portfolio[];
  listStatus: Status;
  listError: string | null;
  /** Selected portfolio (remembered in this browser). */
  activeId: string | null;
  tab: PortfolioTab;
  range: RangeId;
  holdingsSort: HoldingsSort;
  /** Money amounts are blurred (percentages stay visible). */
  privacy: boolean;
  /** Trade markers and the average-cost line on the chart. */
  chartOverlay: boolean;
  /** Holdings shows each position's trade back to the saved targets. */
  showTrades: boolean;
  /** Analysis tab: the open section. Income tab: month or year bars. */
  analysisSection: AnalysisSection;
  incomeView: IncomeView;
  /** Rebalance section: new-cash-only mode and fractional shares (the targets are server-side). */
  rebalanceMode: RebalanceMode;
  rebalanceFractional: boolean;
  /** Gains section: the tax year shown (null = the latest), its start month/day, term split. */
  gainsYear: number | null;
  gainsStartMonth: number;
  gainsStartDay: number;
  termSplit: TermSplit;
  /** Unsaved Rebalance editors by portfolio id (memory only; dropped on save or discard). */
  rebalanceDrafts: Record<string, RebalanceDraft>;
  /** Allocation section: grouping, cash toggle and the concentration thresholds (percent). */
  allocDimension: Dimension;
  allocIncludeCash: boolean;
  holdingLimitPct: number;
  sectorLimitPct: number;
  /** Annual risk-free rate (percent) for Sharpe/Sortino, and the correlation lookback. */
  riskFreePct: number;
  corrLookback: CorrLookback;
  /** Symbol filter of the Activity tab (set by "Show transactions" on a position). */
  activitySymbol: string;
  /** Journal entry open in the editor. */
  journalOpen: string | null;
  /** Rows of the active portfolio, time ascending. */
  transactions: Transaction[];
  journal: JournalEntry[];
  dataStatus: Status;
  dataError: string | null;
  pendingTrade: PendingTrade | null;
  composer: Composer | null;
  /** The broker CSV import dialog is open. */
  importing: boolean;
  /** Bumped when a screenshot is replaced, so the thumbnail reloads. */
  shotVersion: Record<string, number>;
  set: (patch: Partial<PortfolioState>) => void;
}

export const ANALYSIS_DEFAULTS = {
  analysisSection: 'allocation' as AnalysisSection,
  incomeView: 'month' as IncomeView,
  rebalanceMode: 'full' as RebalanceMode,
  rebalanceFractional: false,
  gainsYear: null as number | null,
  gainsStartMonth: 1,
  gainsStartDay: 1,
  termSplit: '1y' as TermSplit,
};

/** A stored tax-year start; a bad month or a day outside it falls back to 1 January. */
function restoreTaxYearStart(
  month: unknown,
  day: unknown,
): { gainsStartMonth: number; gainsStartDay: number } {
  if (
    typeof month === 'number' &&
    typeof day === 'number' &&
    Number.isInteger(month) &&
    Number.isInteger(day) &&
    month >= 1 &&
    month <= 12 &&
    day >= 1 &&
    day <= maxDayOf(month)
  )
    return { gainsStartMonth: month, gainsStartDay: day };
  return { gainsStartMonth: 1, gainsStartDay: 1 };
}

/** Analysis prefs read back from storage; anything invalid falls back to its default. */
export function restoreAnalysis(
  p: Partial<Record<keyof typeof ANALYSIS_DEFAULTS, unknown>>,
): typeof ANALYSIS_DEFAULTS {
  return {
    analysisSection: ANALYSIS_SECTIONS.includes(p.analysisSection as AnalysisSection)
      ? (p.analysisSection as AnalysisSection)
      : ANALYSIS_DEFAULTS.analysisSection,
    incomeView: INCOME_VIEWS.includes(p.incomeView as IncomeView)
      ? (p.incomeView as IncomeView)
      : ANALYSIS_DEFAULTS.incomeView,
    rebalanceMode: REBALANCE_MODES.includes(p.rebalanceMode as RebalanceMode)
      ? (p.rebalanceMode as RebalanceMode)
      : ANALYSIS_DEFAULTS.rebalanceMode,
    rebalanceFractional: p.rebalanceFractional === true,
    gainsYear:
      Number.isInteger(p.gainsYear) &&
      (p.gainsYear as number) >= 1900 &&
      (p.gainsYear as number) <= 2200
        ? (p.gainsYear as number)
        : null,
    ...restoreTaxYearStart(p.gainsStartMonth, p.gainsStartDay),
    termSplit: TERM_SPLITS.includes(p.termSplit as TermSplit)
      ? (p.termSplit as TermSplit)
      : ANALYSIS_DEFAULTS.termSplit,
  };
}

export const ALLOCATION_DEFAULTS = {
  allocDimension: 'holding' as Dimension,
  allocIncludeCash: true,
  holdingLimitPct: 20,
  sectorLimitPct: 40,
};

const limit = (v: unknown, fallback: number): number =>
  typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 100 ? v : fallback;

/** Allocation prefs read back from storage; anything invalid falls back to its default. */
export function restoreAllocation(
  p: Partial<Record<keyof typeof ALLOCATION_DEFAULTS, unknown>>,
): typeof ALLOCATION_DEFAULTS {
  return {
    allocDimension: DIMENSIONS.includes(p.allocDimension as Dimension)
      ? (p.allocDimension as Dimension)
      : ALLOCATION_DEFAULTS.allocDimension,
    allocIncludeCash: p.allocIncludeCash !== false,
    holdingLimitPct: limit(p.holdingLimitPct, ALLOCATION_DEFAULTS.holdingLimitPct),
    sectorLimitPct: limit(p.sectorLimitPct, ALLOCATION_DEFAULTS.sectorLimitPct),
  };
}

export const CORR_LOOKBACKS = ['3M', '6M', '1Y'] as const;
export type CorrLookback = (typeof CORR_LOOKBACKS)[number];

export const RISK_DEFAULTS = {
  riskFreePct: 0,
  corrLookback: '1Y' as CorrLookback,
};

/** Risk prefs read back from storage; anything invalid falls back to its default. */
export function restoreRisk(
  p: Partial<Record<keyof typeof RISK_DEFAULTS, unknown>>,
): typeof RISK_DEFAULTS {
  return {
    riskFreePct:
      typeof p.riskFreePct === 'number' &&
      Number.isFinite(p.riskFreePct) &&
      p.riskFreePct >= 0 &&
      p.riskFreePct <= 100
        ? p.riskFreePct
        : RISK_DEFAULTS.riskFreePct,
    corrLookback: CORR_LOOKBACKS.includes(p.corrLookback as CorrLookback)
      ? (p.corrLookback as CorrLookback)
      : RISK_DEFAULTS.corrLookback,
  };
}

export const usePortfolio = create<PortfolioState>()(
  persist(
    (set) => ({
      portfolios: [],
      listStatus: 'idle',
      listError: null,
      activeId: null,
      tab: 'holdings',
      range: 'All',
      holdingsSort: 'value',
      privacy: false,
      chartOverlay: true,
      showTrades: false,
      ...ANALYSIS_DEFAULTS,
      ...ALLOCATION_DEFAULTS,
      ...RISK_DEFAULTS,
      rebalanceDrafts: {},
      activitySymbol: '',
      journalOpen: null,
      transactions: [],
      journal: [],
      dataStatus: 'idle',
      dataError: null,
      pendingTrade: null,
      composer: null,
      importing: false,
      shotVersion: {},
      set: (patch) => set(patch),
    }),
    {
      name: 'tickerglass-portfolio',
      version: 1,
      partialize: (s) => ({
        activeId: s.activeId,
        tab: s.tab,
        range: s.range,
        holdingsSort: s.holdingsSort,
        privacy: s.privacy,
        chartOverlay: s.chartOverlay,
        analysisSection: s.analysisSection,
        incomeView: s.incomeView,
        rebalanceMode: s.rebalanceMode,
        rebalanceFractional: s.rebalanceFractional,
        gainsYear: s.gainsYear,
        gainsStartMonth: s.gainsStartMonth,
        gainsStartDay: s.gainsStartDay,
        termSplit: s.termSplit,
        allocDimension: s.allocDimension,
        allocIncludeCash: s.allocIncludeCash,
        holdingLimitPct: s.holdingLimitPct,
        sectorLimitPct: s.sectorLimitPct,
        riskFreePct: s.riskFreePct,
        corrLookback: s.corrLookback,
      }),
      merge: (persisted, current) => {
        const p = (persisted ?? {}) as Partial<
          Pick<
            PortfolioState,
            | 'activeId'
            | 'tab'
            | 'range'
            | 'holdingsSort'
            | 'privacy'
            | 'chartOverlay'
            | 'analysisSection'
            | 'incomeView'
            | 'rebalanceMode'
            | 'rebalanceFractional'
            | 'gainsYear'
            | 'gainsStartMonth'
            | 'gainsStartDay'
            | 'termSplit'
            | 'allocDimension'
            | 'allocIncludeCash'
            | 'holdingLimitPct'
            | 'sectorLimitPct'
            | 'riskFreePct'
            | 'corrLookback'
          >
        >;
        return {
          ...current,
          activeId: typeof p.activeId === 'string' ? p.activeId : null,
          tab: restoreTab(p.tab, p.analysisSection),
          range: (['1M', '3M', 'YTD', '1Y', 'All'] as const).includes(p.range as RangeId)
            ? (p.range as RangeId)
            : 'All',
          holdingsSort: HOLDINGS_SORTS.includes(p.holdingsSort as HoldingsSort)
            ? (p.holdingsSort as HoldingsSort)
            : 'value',
          privacy: p.privacy === true,
          chartOverlay: p.chartOverlay !== false,
          ...restoreAnalysis(p),
          ...restoreAllocation(p),
          ...restoreRisk(p),
        };
      },
    },
  ),
);

const get = usePortfolio.getState;
const put = (patch: Partial<PortfolioState>) => usePortfolio.setState(patch);

/** The API order: time, then `seq` (never the id: it is random). */
export function sortTransactions(rows: Transaction[]): Transaction[] {
  return [...rows].sort((a, b) => {
    const d = Date.parse(a.time) - Date.parse(b.time);
    return d !== 0 && !Number.isNaN(d) ? d : a.seq - b.seq;
  });
}

export const activePortfolio = (s: Pick<PortfolioState, 'portfolios' | 'activeId'>) =>
  s.portfolios.find((p) => p.id === s.activeId) ?? null;

// ------------------------------------------------------------- loading

/** Guards against an older load finishing after a newer one. */
let dataToken = 0;

/** Load the portfolio list, then the data of the active one (first when none is chosen). */
export async function loadPortfolios(signal?: AbortSignal): Promise<void> {
  put({ listStatus: 'loading', listError: null });
  try {
    const portfolios = await api.listPortfolios(signal ? { signal } : undefined);
    const cur = get().activeId;
    const activeId = portfolios.some((p) => p.id === cur) ? cur : (portfolios[0]?.id ?? null);
    put({ portfolios, listStatus: 'ready', activeId });
    if (activeId) await loadData(activeId, signal);
    else put({ transactions: [], journal: [], dataStatus: 'idle', dataError: null });
  } catch (e) {
    if (signal?.aborted) return;
    put({ listStatus: 'error', listError: errorMessage(e) });
  }
}

/** Load transactions and journal of `id`. */
export async function loadData(id: string, signal?: AbortSignal): Promise<void> {
  const token = ++dataToken;
  put({ dataStatus: 'loading', dataError: null });
  try {
    const o = signal ? { signal } : undefined;
    const [transactions, journal] = await Promise.all([
      api.listTransactions(id, undefined, o),
      api.listJournal(id, o),
    ]);
    if (token !== dataToken || get().activeId !== id) return;
    put({ transactions: sortTransactions(transactions), journal, dataStatus: 'ready' });
  } catch (e) {
    if (token !== dataToken || signal?.aborted) return;
    put({ dataStatus: 'error', dataError: errorMessage(e) });
  }
}

export async function selectPortfolio(id: string): Promise<void> {
  if (get().activeId === id) return;
  put({
    activeId: id,
    transactions: [],
    journal: [],
    dataStatus: 'loading',
    composer: null,
    importing: false,
    activitySymbol: '',
    journalOpen: null,
  });
  await loadData(id);
}

// ---------------------------------------------------------- portfolios

export async function createPortfolio(input: PortfolioIn): Promise<Portfolio> {
  const created = await api.createPortfolio(input);
  put({ portfolios: [...get().portfolios, created] });
  await selectPortfolio(created.id);
  return created;
}

export async function savePortfolio(id: string, input: PortfolioIn): Promise<Portfolio> {
  const cur = get().portfolios.find((p) => p.id === id);
  const saved = await api.updatePortfolio(id, {
    ...input,
    ...(cur ? { revision: cur.revision } : {}),
  });
  put({ portfolios: get().portfolios.map((p) => (p.id === id ? saved : p)) });
  return saved;
}

export async function removePortfolio(id: string): Promise<void> {
  await api.deletePortfolio(id);
  const portfolios = get().portfolios.filter((p) => p.id !== id);
  const wasActive = get().activeId === id;
  put({ portfolios });
  if (wasActive) {
    put({ activeId: null, transactions: [], journal: [] });
    const next = portfolios[0];
    if (next) await selectPortfolio(next.id);
    else put({ dataStatus: 'idle' });
  }
}

// -------------------------------------------------------- transactions

export async function addTransaction(portfolioId: string, tx: TxIn): Promise<Transaction> {
  const row = await api.createTransaction(portfolioId, tx);
  if (get().activeId === portfolioId)
    put({ transactions: sortTransactions([...get().transactions, row]) });
  return row;
}

export async function saveTransaction(row: Transaction, tx: TxIn): Promise<Transaction> {
  const saved = await api.updateTransaction(row.id, { ...tx, revision: row.revision });
  put({
    transactions: sortTransactions(get().transactions.map((t) => (t.id === row.id ? saved : t))),
  });
  return saved;
}

export async function removeTransaction(id: string): Promise<void> {
  await api.deleteTransaction(id);
  put({
    transactions: get().transactions.filter((t) => t.id !== id),
    // The server unlinks entries (SET NULL); mirror that.
    journal: get().journal.map((j) => (j.transactionId === id ? { ...j, transactionId: null } : j)),
  });
}

/** Reload only the transactions (after an import or its undo). */
export async function reloadTransactions(portfolioId: string): Promise<void> {
  const rows = await api.listTransactions(portfolioId);
  if (get().activeId === portfolioId) put({ transactions: sortTransactions(rows) });
}

export async function importRows(
  portfolioId: string,
  rows: TxIn[],
  source: string,
): Promise<ImportResult> {
  const res = await api.importTransactions(portfolioId, { transactions: rows, source });
  await reloadTransactions(portfolioId);
  return res;
}

export async function undoImportBatch(portfolioId: string, batch: string): Promise<number> {
  const { deleted } = await api.undoImport(portfolioId, batch);
  await reloadTransactions(portfolioId);
  return deleted;
}

// ------------------------------------------------------------ composer

/** Open the add form of the active portfolio, optionally prefilled. */
export function openComposer(
  kind: TxKind = 'buy',
  prefill: Partial<Omit<TxFormState, 'kind'>> = {},
  onCreated?: (tx: Transaction) => void,
): void {
  const p = activePortfolio(get());
  if (!p) return;
  const form = emptyForm(kind, { currency: p.baseCurrency });
  put({
    composer: { editing: null, form: { ...form, ...prefill }, ...(onCreated ? { onCreated } : {}) },
  });
}

export function openEditor(row: Transaction): void {
  put({ composer: { editing: row, form: formFromTransaction(row) } });
}

export function closeComposer(): void {
  put({ composer: null });
}

// ------------------------------------------------------------- journal

export async function addJournalEntry(
  portfolioId: string,
  input: JournalIn,
): Promise<JournalEntry> {
  const entry = await api.createJournalEntry(portfolioId, input);
  if (get().activeId === portfolioId) put({ journal: [entry, ...get().journal] });
  return entry;
}

/** Replace an entry in the list by the server's version. */
export function upsertJournal(entry: JournalEntry): void {
  const list = get().journal;
  put({
    journal: list.some((j) => j.id === entry.id)
      ? list.map((j) => (j.id === entry.id ? entry : j))
      : [entry, ...list],
  });
}

export function patchJournal(id: string, patch: Partial<JournalEntry>): void {
  put({ journal: get().journal.map((j) => (j.id === id ? { ...j, ...patch } : j)) });
}

/**
 * Mark a long plan filled: open the buy form with the plan's symbol, size and entry price;
 * `onFilled` gets the new transaction's id once it is created (closing the form changes nothing).
 * False when the plan has no symbol or entry to prefill from.
 */
export function fillPlan(entry: JournalEntry): boolean {
  if (entry.side !== 'long' || !entry.symbol || entry.entry === null) return false;
  openComposer(
    'buy',
    {
      symbol: entry.symbol,
      price: String(entry.entry),
      ...(entry.quantity !== null ? { quantity: String(entry.quantity) } : {}),
    },
    (tx) => {
      const handler = editorFill.get(entry.id);
      if (handler) handler(tx.id);
      else void saveFilled(entry.id, tx.id);
    },
  );
  return true;
}

/** Open editors take over the fill of their entry (they own its autosave and revision). */
const editorFill = new Map<string, (transactionId: string) => void>();

/** Register the editor of `id`; returns the unregister function. */
export function registerEditorFill(id: string, fn: (transactionId: string) => void): () => void {
  editorFill.set(id, fn);
  return () => {
    if (editorFill.get(id) === fn) editorFill.delete(id);
  };
}

const planBody = (e: JournalEntry): api.JournalIn => ({
  transactionId: e.transactionId,
  symbol: e.symbol,
  noteId: e.noteId,
  setup: e.setup,
  tags: e.tags,
  stop: e.stop,
  rMultiple: e.rMultiple,
  status: e.status,
  side: e.side,
  entry: e.entry,
  target: e.target,
  quantity: e.quantity,
});

/** No editor is open: mark the plan filled and link the transaction straight from the store. */
async function saveFilled(id: string, transactionId: string): Promise<void> {
  let row = get().journal.find((j) => j.id === id);
  try {
    for (let attempt = 0; row && row.status !== 'filled'; attempt++) {
      try {
        const saved = await api.updateJournalEntry(id, {
          ...planBody(row),
          status: 'filled',
          transactionId,
          revision: row.revision,
        });
        upsertJournal(saved);
        return;
      } catch (e) {
        const cur = api.journalConflict(e);
        if (!cur || attempt > 0) throw e;
        upsertJournal(cur);
        row = cur;
      }
    }
  } catch (e) {
    toast(`Bought, but the plan was not marked filled: ${errorMessage(e)}`, 'error');
  }
}

export async function removeJournalEntry(id: string): Promise<void> {
  await api.deleteJournalEntry(id);
  put({ journal: get().journal.filter((j) => j.id !== id) });
}

export async function attachScreenshot(id: string, image: Blob): Promise<void> {
  await api.putScreenshot(id, image);
  // Not the response's entry: it may predate a concurrent autosave of the fields.
  patchJournal(id, { hasScreenshot: true });
  put({ shotVersion: { ...get().shotVersion, [id]: (get().shotVersion[id] ?? 0) + 1 } });
}

export async function removeScreenshot(id: string): Promise<void> {
  await api.deleteScreenshot(id);
  patchJournal(id, { hasScreenshot: false });
}

/** Test hook: back to the initial state. */
export function resetPortfolioStore(): void {
  dataToken++;
  usePortfolio.setState({
    portfolios: [],
    listStatus: 'idle',
    listError: null,
    activeId: null,
    tab: 'holdings',
    range: 'All',
    holdingsSort: 'value',
    privacy: false,
    chartOverlay: true,
    showTrades: false,
    ...ALLOCATION_DEFAULTS,
    ...RISK_DEFAULTS,
    rebalanceDrafts: {},
    activitySymbol: '',
    journalOpen: null,
    transactions: [],
    journal: [],
    dataStatus: 'idle',
    dataError: null,
    pendingTrade: null,
    composer: null,
    importing: false,
    shotVersion: {},
  });
}
