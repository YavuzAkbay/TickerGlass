import { tryParseSymbolExpression, type ExpressionError } from '@tickerglass/engine';
import { SquareFunction } from 'lucide-react';
import type { ReactNode } from 'react';
import { hasOperator } from './operand';

export type QueryKind =
  | { kind: 'plain' }
  /** A symbol expression with its canonical form. */
  | { kind: 'expression'; canonical: string }
  /** A calculation still being typed: `AAPL/`, `(AAPL`. */
  | { kind: 'incomplete' }
  /** Looks like an expression (operators typed) but does not parse. */
  | { kind: 'error'; error: ExpressionError };

/** Two or more alphabetic words in a row ("Class A"): reads like a company name. */
const COMPANY_NAME = /[A-Za-z]+(?: +[A-Za-z]+)+/;

/** The only thing wrong with `q` is that it stops too early. */
function isIncomplete(q: string, error: ExpressionError): boolean {
  if (error.pos === q.length) return true;
  const open = q.split('(').length - q.split(')').length;
  return open > 0 && tryParseSymbolExpression(q + ')'.repeat(open)).ok;
}

/**
 * How a (trimmed) search query reads: plain search text, a symbol expression, an unfinished or
 * a broken one. `calc`: known to be a calculation, so it is never taken for a company name.
 */
export function classifyQuery(q: string, calc = false): QueryKind {
  if (q === '') return { kind: 'plain' };
  const parsed = tryParseSymbolExpression(q);
  if (parsed.ok) {
    return parsed.value.plain
      ? { kind: 'plain' }
      : { kind: 'expression', canonical: parsed.value.canonical };
  }
  if (!hasOperator(q)) return { kind: 'plain' };
  if (isIncomplete(q, parsed.error)) return { kind: 'incomplete' };
  // `Alphabet - Class A` is a name; `TRY=X/apple inc` is a calculation with a name in it.
  return calc || /[+*/]/.test(q) || !COMPANY_NAME.test(q)
    ? { kind: 'error', error: parsed.error }
    : { kind: 'plain' };
}

/** Shown while a calculation is unfinished. */
export function ExpressionHint() {
  return (
    <div className="dlg-expr-hint" role="status">
      Type a symbol or number
    </div>
  );
}

/** Parse error with a caret under the offending character. */
export function ExpressionErrorBox({ query, error }: { query: string; error: ExpressionError }) {
  return (
    <div className="dlg-expr-error" role="alert">
      <pre>
        {query}
        {'\n'}
        {' '.repeat(Math.min(error.pos, query.length))}^
      </pre>
      <span>{error.message}</span>
    </div>
  );
}

interface Props {
  /** Canonical form of the typed expression. */
  canonical: string;
  active: boolean;
  onSelect: () => void;
  onHover: () => void;
  /** Trailing actions (e.g. compare placement buttons). */
  action?: ReactNode;
}

/** Top row of the symbol dialogs when the query is a symbol expression, e.g. AAPL/MSFT. */
export function ExpressionRow({ canonical, active, onSelect, onHover, action }: Props) {
  return (
    <div
      role="option"
      aria-selected={active}
      data-active={active || undefined}
      data-expression
      className={`dlg-symrow${active ? ' active' : ''}`}
      onPointerMove={onHover}
      onClick={onSelect}
    >
      <span className="dlg-symlogo" aria-hidden="true">
        <SquareFunction size={14} />
      </span>
      <span className="dlg-symexpr" title={canonical}>
        {canonical}
      </span>
      <span className="dlg-symbadge">Expression</span>
      {action}
    </div>
  );
}
