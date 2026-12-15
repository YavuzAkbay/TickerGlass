import { AlertCircle, Check } from 'lucide-react';
import { useState } from 'react';
import { SymbolRow, useSymbolSearch } from '../dialogs/symbolSearch';
import '../dialogs/symbolField.css';
import type { SymbolCheck } from './useSymbolCheck';

const MAX = 8;

/**
 * Ticker field with the chart's symbol-search suggestions while typing, and a line under it
 * that confirms the ticker (name, exchange, currency) or says it does not exist.
 */
export function TickerInput({
  id,
  value,
  check,
  placeholder,
  autoFocus,
  error,
  onChange,
  onPick,
}: {
  id?: string;
  value: string;
  /** Result of `useSymbolCheck(value)` in the parent (it also gates saving). */
  check: SymbolCheck;
  placeholder?: string;
  autoFocus?: boolean;
  /** A form error that wins over the check line. */
  error?: string | undefined;
  onChange: (v: string) => void;
  /** A suggestion was chosen (after `onChange`). */
  onPick?: (symbol: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const typed = value.trim();
  const search = useSymbolSearch(open ? typed : '', MAX);
  const shown = open && typed ? search.items.slice(0, MAX) : [];
  const listId = id ? `${id}-list` : undefined;

  const pick = (s: string) => {
    setOpen(false);
    onChange(s);
    onPick?.(s);
  };

  return (
    <div className="sym-field pf-ticker">
      <input
        id={id}
        className="io-input symbol-input"
        value={value}
        placeholder={placeholder}
        autoFocus={autoFocus}
        autoCapitalize="characters"
        autoComplete="off"
        spellCheck={false}
        role="combobox"
        aria-expanded={shown.length > 0}
        aria-controls={listId}
        aria-autocomplete="list"
        aria-invalid={!!error || check.state === 'unknown'}
        onChange={(e) => {
          onChange(e.target.value);
          setOpen(true);
          setActive(0);
        }}
        onFocus={() => setOpen(true)}
        onBlur={() => setOpen(false)}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing || !shown.length) return;
          if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
            e.preventDefault();
            const d = e.key === 'ArrowDown' ? 1 : shown.length - 1;
            setActive((a) => (a + d) % shown.length);
          } else if ((e.key === 'Enter' || e.key === 'Tab') && !e.shiftKey) {
            const s = shown[active]?.symbol;
            if (!s) return;
            e.preventDefault();
            pick(s);
          } else if (e.key === 'Escape') {
            e.stopPropagation();
            setOpen(false);
          }
        }}
      />
      {shown.length ? (
        <div
          id={listId}
          className="sym-field-list pf-ticker-list"
          role="listbox"
          // mousedown, not click: the input's blur would close the list first.
          onMouseDown={(e) => e.preventDefault()}
        >
          {shown.map((r, i) => (
            <SymbolRow
              key={`${r.symbol}|${r.exchange ?? ''}`}
              result={r}
              query={typed}
              active={i === active}
              onHover={() => setActive(i)}
              onSelect={() => pick(r.symbol)}
            />
          ))}
        </div>
      ) : null}
      {error ? (
        <span className="pf-field-err">{error}</span>
      ) : check.state === 'unknown' ? (
        <span className="pf-field-err pf-ticker-note">
          <AlertCircle size={12} aria-hidden="true" />
          No ticker “{typed.toUpperCase()}” found. Pick one from the suggestions.
        </span>
      ) : check.state === 'ok' ? (
        <span className="pf-ticker-note pf-ticker-ok">
          <Check size={12} aria-hidden="true" />
          {[check.meta.name, check.meta.exchangeName ?? check.meta.exchange, check.meta.currency]
            .filter(Boolean)
            .join(' · ')}
        </span>
      ) : check.state === 'checking' ? (
        <span className="pf-ticker-note">Checking…</span>
      ) : null}
    </div>
  );
}
