import { Check, Clock, Search, X } from 'lucide-react';
import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { MAX_CHART_SYMBOL, TOO_LONG_FOR_CHART } from '../commands/core';
import { commands } from '../commands/registry';
import { CalculationBody } from './CalculationBody';
import { useAppStore } from '../store/app';
import { useUiStore } from '../store/ui';
import { flagRows, isFlagRef, resolveActive } from '../watchlist/model';
import { useWatchlistPrefs } from '../watchlist/prefs';
import { useWatchlistStore, validSymbol } from '../watchlist/store';
import type { FlagColor } from '../watchlist/types';
import { Modal } from '../ui/Modal';
import { toast } from '../ui/Toast';
import { SymbolRow, SymbolTabs, matchesTab, type SymbolTab } from './symbolSearch';
import { useExpressionInput } from './useExpressionInput';
import './dialogs.css';

function initialText(arg: unknown): string {
  if (arg && typeof arg === 'object' && 'initial' in arg) {
    const v = (arg as { initial?: unknown }).initial;
    if (typeof v === 'string') return v;
  }
  return '';
}

/** Opened by `watchlist.searchAdd`: picking a result adds it to the list and keeps the dialog open. */
function isAddMode(arg: unknown): boolean {
  return !!arg && typeof arg === 'object' && (arg as { mode?: unknown }).mode === 'watchlist';
}

/** Symbols in the active watchlist (or flag list). */
function useActiveSymbols(): Set<string> {
  const lists = useWatchlistStore((s) => s.lists);
  const flags = useWatchlistStore((s) => s.flags);
  const activeId = useWatchlistPrefs((s) => s.activeId);
  const ref = resolveActive(activeId, lists);
  if (!ref) return new Set();
  if (isFlagRef(ref))
    return new Set(
      flagRows(flags, ref.slice(5) as FlagColor).flatMap((r) =>
        r.kind === 'symbol' ? [r.symbol] : [],
      ),
    );
  return new Set((lists[ref]?.items ?? []).flatMap((i) => (i.type === 'symbol' ? [i.symbol] : [])));
}

/** Symbol search: debounced results, type tabs, recents, keyboard, calculations (`TRY=X/AAPL`). */
export default function SymbolSearchDialog({
  onClose,
  arg,
}: {
  onClose: () => void;
  arg?: unknown;
}) {
  const [tab, setTab] = useState<SymbolTab>('all');
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const recent = useAppStore((s) => s.recentSymbols);
  const addMode = isAddMode(arg);
  const inList = useActiveSymbols();

  const box = useExpressionInput<void>({
    input,
    initial: initialText(arg),
    expressions: !addMode,
    recent,
    filter: (r) => matchesTab(r, tab),
    openUnknown: true,
    onOpen: (symbol) => select(symbol),
  });
  const { query: q, calc, search, rows, idx, term } = box;

  useEffect(() => {
    const el = input.current;
    if (!el) return;
    el.focus();
    el.setSelectionRange(el.value.length, el.value.length);
  }, []);

  useEffect(() => {
    list.current?.querySelector('[data-active]')?.scrollIntoView({ block: 'nearest' });
  }, [idx, rows.length]);

  const select = (ticker: string) => {
    const t = ticker.trim().toUpperCase();
    if (!t) return;
    if (!addMode && t.length > MAX_CHART_SYMBOL) {
      toast(TOO_LONG_FOR_CHART, 'error');
      return;
    }
    if (addMode) {
      if (!validSymbol(t)) {
        toast(`“${t}” is not a valid symbol`, 'error');
        return;
      }
      commands.execute('watchlist.addSymbol', t);
      box.clear();
      return;
    }
    commands.execute('chart.setSymbol', t);
    // "Open" means go to the chart, also from a full-window screen (watchlists).
    if (useUiStore.getState().screen !== 'charts') useUiStore.getState().closeScreen();
    onClose();
  };

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.nativeEvent.isComposing) return;
    if (e.key === 'ArrowDown') box.move(1);
    else if (e.key === 'ArrowUp') box.move(-1);
    else if (e.key === 'Enter') box.submit();
    else return;
    e.preventDefault();
  };

  const suggestions = rows.map((r, i) => (
    <SymbolRow
      key={`${r.symbol}-${i}`}
      result={r}
      query={term}
      active={i === idx}
      onHover={() => box.hover(i)}
      onSelect={() => box.pick(i)}
      {...(addMode && inList.has(r.symbol.toUpperCase())
        ? { action: <Check size={16} className="dlg-row-added" aria-label="In list" /> }
        : {})}
    />
  ));

  let body: ReactNode;
  if (calc) {
    body = (
      <CalculationBody box={box} suggestions={suggestions} onOpen={(symbol) => select(symbol)} />
    );
  } else if (q === '' && rows.length === 0) {
    body = (
      <div className="dlg-empty">Type a ticker or company name, e.g. AAPL, BTC-USD, EURUSD=X</div>
    );
  } else if (search.error) {
    body = (
      <div className="dlg-empty dlg-error" role="alert">
        Search failed: {search.error}
        <div className="dlg-empty-hint">
          Press <kbd>Enter</kbd> to open <b>{q.toUpperCase()}</b> anyway
        </div>
      </div>
    );
  } else if (search.tooShort) {
    body = (
      <div className="dlg-empty">
        Type at least {search.minChars} characters to search
        <div className="dlg-empty-hint">
          Press <kbd>Enter</kbd> to open <b>{q.toUpperCase()}</b>
        </div>
      </div>
    );
  } else if (rows.length === 0 && search.fresh) {
    body = (
      <div className="dlg-empty">
        No symbols match <b>{q}</b>
        {tab !== 'all' ? ' in this category' : ''}
        <div className="dlg-empty-hint">
          Press <kbd>Enter</kbd> to open <b>{q.toUpperCase()}</b>
        </div>
      </div>
    );
  } else if (rows.length === 0) {
    body = <div className="dlg-empty">Searching…</div>;
  } else {
    body = suggestions;
  }

  return (
    <Modal
      title={addMode ? 'Add symbol to watchlist' : 'Symbol search'}
      onClose={onClose}
      width={640}
      top
      className="dlg-symsearch"
    >
      <div className="dlg-search">
        <Search size={18} strokeWidth={1.8} className="dlg-search-icon" />
        <input
          ref={input}
          className="dlg-search-input symbol-input"
          autoCapitalize="characters"
          {...box.inputProps}
          placeholder={
            addMode ? 'Symbol, ISIN, or company' : 'Symbol, company, or calculation like AAPL/MSFT'
          }
          aria-label="Search symbols"
          role="combobox"
          aria-expanded
          aria-controls="dlg-symsearch-list"
          aria-autocomplete="list"
          spellCheck={false}
          autoComplete="off"
          onKeyDown={onKeyDown}
        />
        {search.loading ? <span className="dlg-spinner" aria-label="Loading" /> : null}
        {box.text ? (
          <button
            type="button"
            className="io-icon-btn dlg-clear"
            aria-label="Clear"
            onClick={box.clear}
          >
            <X size={16} />
          </button>
        ) : null}
      </div>
      {q !== '' && (!calc || term !== '') ? (
        <SymbolTabs
          tab={tab}
          onChange={(t) => {
            setTab(t);
            box.resetActive();
            input.current?.focus();
          }}
        />
      ) : q === '' && rows.length > 0 ? (
        <div className="dlg-section-title">
          <Clock size={13} /> Recent
        </div>
      ) : null}
      <div
        ref={list}
        id="dlg-symsearch-list"
        className={`dlg-list${search.loading && rows.length ? ' stale' : ''}`}
        role="listbox"
        aria-label={q === '' ? 'Recent symbols' : 'Search results'}
      >
        {body}
      </div>
      <div className="dlg-hints">
        <span>
          <kbd>↑</kbd>
          <kbd>↓</kbd> {addMode ? 'navigate' : 'fill in'}
        </span>
        {addMode ? null : (
          <span>
            <kbd>+</kbd>
            <kbd>-</kbd>
            <kbd>*</kbd>
            <kbd>/</kbd> calculate
          </span>
        )}
        <span>
          <kbd>Enter</kbd> select
        </span>
        <span>
          <kbd>Esc</kbd> close
        </span>
      </div>
    </Modal>
  );
}
