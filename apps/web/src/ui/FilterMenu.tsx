import { Check, ChevronDown } from 'lucide-react';
import { useState, type ComponentType } from 'react';
import { Popover } from './Popover';
import './section.css';

export interface FilterGroup {
  id: string;
  /** Heading; omit it when the button already names the only group. */
  label?: string;
  options: readonly { value: string; label: string; count?: number }[];
  selected: readonly string[];
  /** Several at once (check marks), else exactly one. */
  multi?: boolean;
  onChange: (selected: string[]) => void;
}

interface Props {
  /** Text on the button, e.g. "All sectors" or "3 sectors". */
  label: string;
  /** Accessible name when the text alone does not say what it filters. */
  title?: string;
  icon?: ComponentType<{ size?: number; 'aria-hidden'?: boolean }>;
  /** Something is narrowed: the text takes the accent. */
  active?: boolean;
  groups: readonly FilterGroup[];
  placement?: 'bottom-start' | 'bottom-end';
  testId?: string;
}

/** The selection after a click on `value`: toggled in a multi group, replaced in a single one. */
export function nextSelection(g: Pick<FilterGroup, 'selected' | 'multi'>, value: string): string[] {
  if (!g.multi) return [value];
  return g.selected.includes(value)
    ? g.selected.filter((v) => v !== value)
    : [...g.selected, value];
}

/** One quiet button for a set of choices. The list stays open while picking. */
export function FilterMenu({ label, title, icon: Icon, active, groups, placement, testId }: Props) {
  const [btn, setBtn] = useState<HTMLButtonElement | null>(null);
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        ref={setBtn}
        type="button"
        className="fm-btn"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={title ? `${title}: ${label}` : undefined}
        data-active={active ?? false}
        data-testid={testId}
        onClick={() => setOpen((o) => !o)}
      >
        {Icon ? <Icon size={14} aria-hidden /> : null}
        <span>{label}</span>
        <ChevronDown size={14} aria-hidden="true" />
      </button>
      <Popover
        anchor={btn}
        open={open}
        onClose={() => setOpen(false)}
        placement={placement ?? 'bottom-start'}
        ignore={[btn]}
        sheet
      >
        <div className="fm-pop" role="group" aria-label={title ?? label}>
          {groups.map((g) => (
            <div
              key={g.id}
              className="fm-group"
              role={g.multi ? 'group' : 'radiogroup'}
              aria-label={g.label ?? title ?? label}
            >
              {g.label ? <h4>{g.label}</h4> : null}
              {g.options.map((o) => (
                <button
                  key={o.value}
                  type="button"
                  role={g.multi ? 'checkbox' : 'radio'}
                  className="fm-opt"
                  aria-checked={g.selected.includes(o.value)}
                  data-testid={testId ? `${testId}-${o.value}` : undefined}
                  onClick={() => g.onChange(nextSelection(g, o.value))}
                >
                  <Check size={14} aria-hidden="true" />
                  <span>{o.label}</span>
                  {o.count === undefined ? null : <em>{o.count}</em>}
                </button>
              ))}
            </div>
          ))}
        </div>
      </Popover>
    </>
  );
}
