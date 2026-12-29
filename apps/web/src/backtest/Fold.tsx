import { ChevronDown } from 'lucide-react';
import { useId, type ReactNode } from 'react';

/** One row with a chevron; the body is only shown when open. */
export function Fold({
  title,
  summary,
  open,
  onToggle,
  children,
}: {
  title: string;
  summary?: string;
  open: boolean;
  onToggle: () => void;
  children: ReactNode;
}) {
  const id = useId();
  return (
    <div className="bt-foldwrap">
      <button
        type="button"
        className="bt-fold"
        aria-expanded={open}
        aria-controls={id}
        onClick={onToggle}
      >
        <span>{title}</span>
        {summary && !open ? <span className="sx-hint bt-summary">{summary}</span> : null}
        <ChevronDown size={15} />
      </button>
      <div id={id} className="bt-foldbody" hidden={!open}>
        {open ? children : null}
      </div>
    </div>
  );
}
