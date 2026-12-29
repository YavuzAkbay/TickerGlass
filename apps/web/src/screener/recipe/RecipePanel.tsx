/**
 * The left column: everything that narrows the results. In a narrow page (docked, phone) it
 * folds into one summary line that opens above the results.
 */
import { ChevronDown } from 'lucide-react';
import { useState, type ReactNode } from 'react';

export function RecipePanel({
  label,
  summary,
  children,
}: {
  label: string;
  summary: string;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  return (
    <aside className={`scr-recipe${open ? ' open' : ''}`} aria-label={label}>
      <button
        type="button"
        className="scr-recipe-summary sx-narrow"
        aria-expanded={open}
        data-testid="scr-recipe-toggle"
        onClick={() => setOpen((o) => !o)}
      >
        <span>{summary}</span>
        <ChevronDown size={14} aria-hidden="true" />
      </button>
      <div className="scr-recipe-body">{children}</div>
    </aside>
  );
}
