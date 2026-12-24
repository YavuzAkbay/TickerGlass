import {
  useLayoutEffect,
  useRef,
  useState,
  type ChangeEvent,
  type RefObject,
  type SyntheticEvent,
} from 'react';
import type { SymbolSearchResult } from '@tickerglass/engine';
import { classifyQuery, type QueryKind } from '../compare/ExpressionRow';
import { hasOperator, operandAt, replaceOperand, symbolText } from '../compare/operand';
import { enterChoice, useDeferredEnter, useSymbolSearch, type SymbolSearch } from './symbolSearch';

interface State {
  /** What the user typed. The suggestions belong to this text, also after a fill. */
  typed: string;
  caret: number;
  /** The box shows a suggestion filled in by the arrow keys or a click. */
  filled: { text: string; caret: number; symbol: string } | null;
  /** Highlighted row; null = the default one. */
  active: number | null;
  /** Symbols picked from suggestions: never swapped for another match. */
  picked: string[];
  /** An operator followed a picked symbol, so this is a calculation and not a company name. */
  calc: boolean;
}

export interface ExpressionInput<T> {
  /** Text in the box. */
  text: string;
  /** Trimmed text the suggestions belong to. */
  query: string;
  /** The box shows a filled in suggestion. */
  filled: boolean;
  /** More than one symbol: suggestions complete the operand at the caret. */
  calc: boolean;
  /** In a calculation, how the text Enter opens reads. */
  preview: QueryKind;
  /** That text. */
  previewText: string;
  search: SymbolSearch;
  /** The name being looked up. */
  term: string;
  rows: SymbolSearchResult[];
  idx: number;
  inputProps: {
    value: string;
    onChange: (e: ChangeEvent<HTMLInputElement>) => void;
    onSelect: (e: SyntheticEvent<HTMLInputElement>) => void;
  };
  hover: (i: number) => void;
  /** Arrow keys: fill in the next (1) or previous (-1) suggestion. */
  move: (dir: 1 | -1) => void;
  /** Click on a suggestion: opens a lone symbol, fills in an operand. */
  pick: (i: number, arg: T) => void;
  /** Enter. */
  submit: (arg: T) => void;
  clear: () => void;
  setText: (text: string) => void;
  /** Fill `symbol` in, for a caller with a list of its own; null goes back to the typed text. */
  fillSymbol: (symbol: string | null) => void;
  /** The list changed under the highlight (another tab). */
  resetActive: () => void;
}

interface Options<T> {
  input: RefObject<HTMLInputElement | null>;
  initial?: string;
  /** False: a plain symbol search whose arrow keys only move the highlight. */
  expressions?: boolean;
  /** Listed while the box is empty. */
  recent?: string[];
  filter: (r: SymbolSearchResult) => boolean;
  limit?: number;
  /** The text is a command of the caller: neither a calculation nor a name to look up. */
  isCommand?: (query: string) => boolean;
  /** Enter opens the typed text when nothing matches. */
  openUnknown?: boolean;
  onOpen: (symbol: string, arg: T) => void;
}

type Pending<T> = { kind: 'move'; dir: 1 | -1 } | { kind: 'enter'; arg: T };

/**
 * A symbol search box that also takes calculations (`TRY=X/AAPL`, `0.54*AAPL`): the search runs
 * on the operand at the caret, and the arrow keys fill the suggestion in.
 */
export function useExpressionInput<T>({
  input,
  initial = '',
  expressions = true,
  recent = [],
  filter,
  limit,
  isCommand,
  openUnknown = false,
  onOpen,
}: Options<T>): ExpressionInput<T> {
  const [s, setS] = useState<State>(() => ({
    typed: initial,
    caret: initial.length,
    filled: null,
    active: null,
    picked: [],
    calc: false,
  }));
  /** Caret to restore after the text was changed from code. */
  const pendingCaret = useRef<number | null>(null);
  useLayoutEffect(() => {
    const at = pendingCaret.current;
    if (at === null) return;
    pendingCaret.current = null;
    input.current?.setSelectionRange(at, at);
  });

  const text = s.filled?.text ?? s.typed;
  const query = s.typed.trim();
  const command = isCommand?.(query) ?? false;
  const calc = expressions && !command && classifyQuery(query, s.calc).kind !== 'plain';
  const operand = operandAt(s.typed, s.caret);
  const term = calc ? (operand.isNumber ? '' : operand.text) : command ? '' : query;
  const search = useSymbolSearch(term, limit);

  const rows: SymbolSearchResult[] =
    query === ''
      ? recent.map((symbol) => ({ symbol, name: '', exchange: null, type: null }))
      : search.items.filter(filter);
  const isPicked = s.picked.includes(term.toUpperCase());
  // An exact ticker wins over a better ranked match when it is part of a calculation.
  const exact = calc ? rows.findIndex((r) => r.symbol.toUpperCase() === term.toUpperCase()) : 0;
  const idx = Math.max(0, Math.min(s.active ?? exact, rows.length - 1));

  const fillText = (symbol: string) => {
    if (calc) return replaceOperand(s.typed, operand, symbol);
    // Recent entries can be calculations themselves: they are canonical already.
    const t = query === '' ? symbol : symbolText(symbol);
    return { text: t, caret: t.length };
  };

  const suggested = rows[idx];
  const previewText = (
    calc && !s.filled && !isPicked && search.fresh && suggested
      ? fillText(suggested.symbol).text
      : text
  ).trim();
  const preview: QueryKind = calc ? classifyQuery(previewText, true) : { kind: 'plain' };

  const fillWith = (symbol: string, i: number | null) => {
    const next = fillText(symbol);
    pendingCaret.current = next.caret;
    setS({ ...s, active: i, filled: { ...next, symbol } });
  };
  const fill = (i: number) => {
    const row = rows[i];
    if (row) fillWith(row.symbol, i);
  };

  const moveNow = (dir: 1 | -1) => {
    const n = rows.length;
    if (n === 0) return;
    if (!expressions) setS({ ...s, active: (idx + dir + n) % n });
    else if (s.filled) fill((idx + dir + n) % n);
    else fill(dir === 1 ? idx : (idx - 1 + n) % n);
  };

  const reset = (typed: string) =>
    setS({ typed, caret: typed.length, filled: null, active: null, picked: [], calc: false });

  const open = (symbol: string | undefined, arg: T) => {
    if (symbol) onOpen(symbol, arg);
  };
  const openPreview = (arg: T) => {
    if (preview.kind === 'expression') onOpen(preview.canonical, arg);
  };

  const { defer } = useDeferredEnter<Pending<T>>(search.fresh, term, (p) => {
    if (p.kind === 'move') moveNow(p.dir);
    else if (calc) openPreview(p.arg);
    else
      open(
        enterChoice(
          rows.map((r) => r.symbol),
          query,
        ),
        p.arg,
      );
  });

  return {
    text,
    query,
    filled: s.filled !== null,
    calc,
    preview,
    previewText,
    search,
    term,
    rows,
    idx,
    inputProps: {
      value: text,
      onChange: (e) => {
        let value = e.target.value;
        let caret = e.target.selectionStart ?? value.length;
        const { filled } = s;
        if (filled) {
          const head = filled.text.slice(0, filled.caret);
          const tail = filled.text.slice(filled.caret);
          // A hyphen right after a picked symbol subtracts; without spaces it would join the name.
          if (value === `${head}-${tail}`) {
            value = `${head} - ${tail}`;
            caret = head.length + 3;
            pendingCaret.current = caret;
          }
        }
        setS({
          typed: value,
          caret,
          filled: null,
          active: null,
          picked: filled ? [...s.picked, filled.symbol.toUpperCase()] : s.picked,
          calc: (s.calc || filled !== null) && hasOperator(value),
        });
      },
      onSelect: (e) => {
        const caret = e.currentTarget.selectionStart ?? 0;
        if (e.currentTarget.value !== text) return;
        if (!calc || caret === (s.filled?.caret ?? s.caret)) return;
        // Moving to another operand keeps what was filled in.
        setS({
          ...s,
          typed: text,
          caret,
          filled: null,
          active: null,
          picked: s.filled ? [...s.picked, s.filled.symbol.toUpperCase()] : s.picked,
        });
      },
    },
    hover: (i) => {
      if (!s.filled && i !== idx) setS({ ...s, active: i });
    },
    move: (dir) => {
      if (search.fresh || !expressions) moveNow(dir);
      else defer({ kind: 'move', dir });
    },
    pick: (i, arg) => {
      if (calc) {
        fill(i);
        input.current?.focus();
      } else open(rows[i]?.symbol, arg);
    },
    submit: (arg) => {
      if (calc) {
        if (s.filled || isPicked || search.fresh) openPreview(arg);
        else defer({ kind: 'enter', arg });
      } else if (s.filled) open(text, arg);
      else if (query === '' || search.fresh)
        open(rows[idx]?.symbol ?? (openUnknown ? query : undefined), arg);
      else defer({ kind: 'enter', arg });
    },
    clear: () => {
      reset('');
      input.current?.focus();
    },
    setText: reset,
    fillSymbol: (symbol) => {
      if (symbol !== null) fillWith(symbol, null);
      else if (s.filled) setS({ ...s, active: null, filled: null });
    },
    resetActive: () => setS({ ...s, active: null, filled: null }),
  };
}
