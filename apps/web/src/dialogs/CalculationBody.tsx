import type { ReactNode } from 'react';
import { ExpressionErrorBox, ExpressionHint, ExpressionRow } from '../compare/ExpressionRow';
import type { ExpressionInput } from './useExpressionInput';

interface Props<T> {
  box: ExpressionInput<T>;
  /** Rows for the operand being typed. */
  suggestions: ReactNode[];
  onOpen: (canonical: string) => void;
  /** Trailing actions of the result row. */
  action?: (symbol: string, disabled: boolean) => ReactNode;
}

/** Dialog list while a calculation is typed: what Enter opens, then matches for the operand. */
export function CalculationBody<T>({ box, suggestions, onOpen, action }: Props<T>) {
  const { preview, previewText, search, term } = box;
  const looking = term !== '';
  // A company name ("apple inc") does not parse until its ticker is known.
  const waiting = looking && !search.fresh;
  return (
    <>
      {preview.kind === 'expression' ? (
        <div className="dlg-expr-pin" role="presentation">
          <ExpressionRow
            canonical={preview.canonical}
            active={suggestions.length === 0}
            onHover={() => undefined}
            onSelect={() => onOpen(preview.canonical)}
            action={action?.(preview.canonical, false)}
          />
        </div>
      ) : preview.kind === 'error' && !waiting ? (
        <>
          <ExpressionErrorBox query={previewText} error={preview.error} />
          {action ? <div className="dlg-compare-actions">{action(previewText, true)}</div> : null}
        </>
      ) : preview.kind === 'incomplete' && !looking ? (
        <ExpressionHint />
      ) : null}
      {looking && suggestions.length > 0 ? (
        suggestions
      ) : waiting ? (
        <div className="dlg-empty">Searching…</div>
      ) : looking && search.error ? (
        <div className="dlg-empty dlg-error" role="alert">
          Search failed: {search.error}
        </div>
      ) : null}
    </>
  );
}
