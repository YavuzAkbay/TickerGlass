/** The quiet last row of the recipe: opens the exact editor. */
import { ChevronRight } from 'lucide-react';
import type { ReactNode } from 'react';
import { useT } from '../../i18n';

export function AdvancedRow({
  label,
  count,
  open,
  onToggle,
  onClear,
  summary,
  testId,
  clearTestId,
  children,
}: {
  label: string;
  count: number;
  open: boolean;
  onToggle: () => void;
  /** Removes every condition; omit when there is nothing to remove. */
  onClear?: (() => void) | undefined;
  /** The rules in words, as a tooltip. */
  summary?: string | undefined;
  testId: string;
  clearTestId: string;
  children: ReactNode;
}) {
  const t = useT();
  return (
    <section className="scr-sec scr-advanced">
      <div className="scr-advanced-head">
        <button
          type="button"
          className="scr-adv-row"
          aria-expanded={open}
          aria-controls={`${testId}-panel`}
          title={summary || undefined}
          data-testid={testId}
          onClick={onToggle}
        >
          <ChevronRight size={14} aria-hidden="true" />
          <span>{label}</span>
          {count > 0 ? (
            <em className="rs-num" data-testid="scr-rule-count">
              {count}
            </em>
          ) : null}
        </button>
        {onClear ? (
          <button type="button" className="scr-textbtn" data-testid={clearTestId} onClick={onClear}>
            {t('scx.clearAll')}
          </button>
        ) : null}
      </div>
      {open ? <div id={`${testId}-panel`}>{children}</div> : null}
    </section>
  );
}
