import type { Ledger } from '@tickerglass/portfolio';
import { CornerDownLeft, Zap } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { errorMessage } from '../api/client';
import type { Portfolio } from '../api/portfolio';
import { SymbolRow, useSymbolSearch } from '../dialogs/symbolSearch';
import '../dialogs/symbolField.css';
import { useLiveQuote } from '../quotes/hooks';
import { actionToast, toast } from '../ui/Toast';
import { parseQuickTrade, QUICK_HELP, type QuickContext } from './quickTrade';
import { addTransaction, removeTransaction, usePortfolio } from './store';
import { validateTxForm } from './txForm';
import { useSymbolCheck } from './useSymbolCheck';

/** Wait this long after typing stops before subscribing to the typed symbol's quote. */
const QUOTE_DELAY = 300;
const MAX_SUGGEST = 6;

function useDebounced<T>(value: T, ms: number): T {
  const [v, setV] = useState(value);
  useEffect(() => {
    const id = setTimeout(() => setV(value), ms);
    return () => clearTimeout(id);
  }, [value, ms]);
  return v;
}

interface Props {
  portfolio: Portfolio;
  ledger: Ledger;
}

/** One-line trade entry: `buy 10 aapl 182.5`. Enter saves, Tab opens the full form, Esc clears. */
export function QuickTradeLine({ portfolio, ledger }: Props) {
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [focused, setFocused] = useState(false);
  const ref = useRef<HTMLInputElement>(null);

  const base = useMemo<QuickContext>(() => {
    const held = new Map<string, { quantity: number; currency: string }>();
    for (const p of ledger.positions)
      if (p.quantity > 0 && !held.has(p.symbol))
        held.set(p.symbol, { quantity: p.quantity, currency: p.currency });
    return {
      baseCurrency: portfolio.baseCurrency,
      quote: () => undefined,
      position: (s) => held.get(s),
    };
  }, [ledger, portfolio.baseCurrency]);

  // First pass without quotes finds the symbol; its live quote then completes the line.
  const probe = useMemo(() => parseQuickTrade(text, base), [text, base]);
  const typed = probe.state === 'empty' ? null : probe.symbol;
  const symbol = useDebounced(typed, QUOTE_DELAY);
  const live = useLiveQuote(symbol);
  const result = useMemo(
    () =>
      parseQuickTrade(text, {
        ...base,
        quote: (s) =>
          s === symbol && live ? { last: live.last, currency: live.currency } : undefined,
      }),
    [text, base, symbol, live],
  );

  // The ticker being typed (the last word, while the caret is at the end) gets suggestions.
  const tail = /(\S+)$/.exec(text)?.[1] ?? '';
  const typingTicker = !!typed && tail.toUpperCase() === typed && focused;
  const [active, setActive] = useState(0);
  const search = useSymbolSearch(typingTicker ? tail : '', MAX_SUGGEST);
  const suggestions =
    typingTicker && search.fresh
      ? search.items.slice(0, MAX_SUGGEST).filter(
          (r, _, all) =>
            // A lone exact match needs no list.
            !(all.length === 1 && r.symbol.toUpperCase() === typed),
        )
      : [];
  const pickTicker = (sym: string) => {
    setText(`${text.slice(0, text.length - tail.length)}${sym} `);
    setActive(0);
    ref.current?.focus();
  };

  // A ticker the provider does not know can never be priced or valued.
  const check = useSymbolCheck(result.state === 'empty' ? null : result.symbol);
  const unknown = check.state === 'unknown' && result.state !== 'empty' ? result.symbol : null;
  const ready = result.state === 'ok' && !unknown;

  const openFull = () => {
    if (result.state === 'empty' || !result.form) return;
    usePortfolio.getState().set({ composer: { editing: null, form: result.form } });
    setText('');
  };

  const save = async () => {
    if (busy || result.state !== 'ok' || unknown) return;
    const res = validateTxForm(result.form);
    if (!res.ok) return;
    setBusy(true);
    try {
      const row = await addTransaction(portfolio.id, res.tx);
      setText('');
      actionToast(
        `Added: ${result.summary}`,
        [
          {
            label: 'Undo',
            run: () =>
              void removeTransaction(row.id).catch((e: unknown) =>
                toast(`Undo failed: ${errorMessage(e)}`, 'error'),
              ),
          },
        ],
        'success',
        6000,
      );
    } catch (e) {
      toast(`Could not add: ${errorMessage(e)}`, 'error');
    } finally {
      setBusy(false);
      ref.current?.focus();
    }
  };

  return (
    <div className="pf-quick">
      <label className={`pf-quick-box${result.state === 'invalid' || unknown ? ' invalid' : ''}`}>
        <Zap size={14} aria-hidden="true" />
        <input
          ref={ref}
          value={text}
          spellCheck={false}
          autoComplete="off"
          aria-label="Quick trade"
          aria-describedby="pf-quick-preview"
          placeholder="Quick add, e.g. buy 10 AAPL 182.5"
          title={QUICK_HELP}
          disabled={busy}
          role="combobox"
          aria-expanded={suggestions.length > 0}
          aria-controls="pf-quick-list"
          aria-autocomplete="list"
          onChange={(e) => {
            setText(e.target.value);
            setActive(0);
          }}
          onFocus={() => setFocused(true)}
          onBlur={() => setFocused(false)}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing) return;
            if (suggestions.length) {
              if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                e.preventDefault();
                const d = e.key === 'ArrowDown' ? 1 : suggestions.length - 1;
                setActive((a) => (a + d) % suggestions.length);
                return;
              }
              if ((e.key === 'Enter' || e.key === 'Tab') && !e.shiftKey) {
                e.preventDefault();
                pickTicker(suggestions[active]?.symbol ?? tail.toUpperCase());
                return;
              }
            }
            if (e.key === 'Enter') {
              e.preventDefault();
              if (ready) void save();
              else openFull();
            } else if (e.key === 'Tab' && text.trim() && !e.shiftKey) {
              e.preventDefault();
              openFull();
            } else if (e.key === 'Escape' && text) {
              e.stopPropagation();
              setText('');
            }
          }}
        />
        {ready ? <CornerDownLeft size={13} aria-hidden="true" className="pf-quick-enter" /> : null}
      </label>
      {suggestions.length ? (
        <div
          id="pf-quick-list"
          className="sym-field-list pf-quick-list"
          role="listbox"
          aria-label="Ticker suggestions"
          onMouseDown={(e) => e.preventDefault()}
        >
          {suggestions.map((r, i) => (
            <SymbolRow
              key={`${r.symbol}|${r.exchange ?? ''}`}
              result={r}
              query={tail}
              active={i === active}
              onHover={() => setActive(i)}
              onSelect={() => pickTicker(r.symbol)}
            />
          ))}
        </div>
      ) : null}
      <div id="pf-quick-preview" className="pf-quick-preview" aria-live="polite">
        {unknown ? (
          <span className="pf-quick-hint pf-quick-bad">
            No ticker “{unknown}” found. Keep typing and pick one from the suggestions.
          </span>
        ) : result.state === 'ok' ? (
          <>
            <span className="pf-quick-sum">{result.summary}</span>
            {result.livePrice ? <span className="pf-quick-tag">live price</span> : null}
            <span className="pf-quick-keys">Enter add · Tab edit</span>
          </>
        ) : result.state === 'invalid' ? (
          <span className="pf-quick-hint">
            {result.hint}
            {result.form ? ' · Tab opens the form' : ''}
          </span>
        ) : focused ? (
          <span className="pf-quick-hint">{QUICK_HELP}</span>
        ) : null}
      </div>
    </div>
  );
}
