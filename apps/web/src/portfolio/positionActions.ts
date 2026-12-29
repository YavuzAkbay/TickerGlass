/** Actions on a held position: the row's hover buttons and its context menu. */
import { BookOpen, CandlestickChart, Coins, List, Minus, Plus, X } from 'lucide-react';
import { errorMessage } from '../api/client';
import type { Transaction } from '../api/portfolio';
import { commands } from '../commands/registry';
import { openContextMenu } from '../ui/ContextMenu';
import type { MenuItem } from '../ui/Menu';
import { toast } from '../ui/Toast';
import { addJournalEntry, openComposer, usePortfolio } from './store';

export interface PositionRef {
  symbol: string;
  currency: string;
  quantity: number;
  /** Last price in the position's currency. */
  last: number | null;
}

/** Live quotes carry float noise; 7 significant digits is plenty for a price field. */
const priceText = (n: number | null): string =>
  n === null || !Number.isFinite(n) ? '' : String(Number(n.toPrecision(7)));

export const buyMore = (p: PositionRef) =>
  openComposer('buy', { symbol: p.symbol, currency: p.currency, price: priceText(p.last) });

export const sell = (p: PositionRef) =>
  openComposer('sell', { symbol: p.symbol, currency: p.currency, price: priceText(p.last) });

/** The sell form prefilled with the whole position at the last price; the user confirms it. */
export const closePosition = (p: PositionRef) =>
  openComposer('sell', {
    symbol: p.symbol,
    currency: p.currency,
    quantity: String(p.quantity),
    price: priceText(p.last),
  });

export const addDividend = (p: PositionRef) =>
  openComposer('dividend', { symbol: p.symbol, currency: p.currency });

export const showTransactions = (symbol: string) =>
  usePortfolio.getState().set({ tab: 'activity', activitySymbol: symbol });

/** A new journal entry, opened in the Journal tab. */
async function addEntry(symbol: string | null, transactionId: string | null): Promise<void> {
  const { activeId } = usePortfolio.getState();
  if (!activeId) return;
  try {
    const e = await addJournalEntry(activeId, {
      transactionId,
      symbol,
      noteId: null,
      setup: null,
      tags: [],
      stop: null,
      rMultiple: null,
    });
    usePortfolio.getState().set({ tab: 'journal', journalOpen: e.id });
  } catch (err) {
    toast(`Could not add the entry: ${errorMessage(err)}`, 'error');
  }
}

/** For the symbol, linked to its latest buy. */
export function newJournalEntry(symbol: string): Promise<void> {
  let lastBuy: Transaction | undefined;
  for (const t of usePortfolio.getState().transactions)
    if (t.kind === 'buy' && t.symbol === symbol) lastBuy = t;
  return addEntry(symbol, lastBuy?.id ?? null);
}

/** Linked to this trade. */
export const journalForTrade = (t: Transaction): Promise<void> => addEntry(t.symbol, t.id);

export const openJournalEntry = (id: string) =>
  usePortfolio.getState().set({ tab: 'journal', journalOpen: id });

export function positionMenu(p: PositionRef, x: number, y: number): void {
  const items: MenuItem[] = [
    {
      label: 'Open chart',
      icon: CandlestickChart,
      onSelect: () => commands.execute('chart.setSymbol', p.symbol),
    },
    { type: 'separator' },
    { label: 'Buy more', icon: Plus, onSelect: () => buyMore(p) },
    { label: 'Sell', icon: Minus, onSelect: () => sell(p) },
    { label: 'Close position', icon: X, onSelect: () => closePosition(p) },
    { label: 'Add dividend', icon: Coins, onSelect: () => addDividend(p) },
    { type: 'separator' },
    { label: 'Show transactions', icon: List, onSelect: () => showTransactions(p.symbol) },
    { label: 'New journal entry', icon: BookOpen, onSelect: () => void newJournalEntry(p.symbol) },
  ];
  openContextMenu(x, y, items);
}
