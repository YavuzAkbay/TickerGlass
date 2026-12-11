import type { LucideIcon } from 'lucide-react';
import type { ReactNode } from 'react';
import '../sidebar/sidebar.css';

export interface PanelEmptyAction {
  label: string;
  onClick: () => void;
  icon?: LucideIcon;
  testId?: string;
}

/** Empty state of a Navigator panel: badged icon, title, muted text and one primary button. */
export function PanelEmpty({
  icon: Icon,
  title,
  text,
  action,
  testId,
}: {
  icon: LucideIcon;
  title: string;
  text?: ReactNode;
  action?: PanelEmptyAction;
  testId?: string | undefined;
}) {
  const ActionIcon = action?.icon;
  return (
    <div className="rs-empty" data-testid={testId}>
      <Icon aria-hidden="true" />
      <div className="rs-empty-title">{title}</div>
      {text ? <div className="rs-empty-text">{text}</div> : null}
      {action ? (
        <button
          type="button"
          className="io-btn io-btn-primary rs-empty-btn"
          data-testid={action.testId}
          onClick={action.onClick}
        >
          {ActionIcon ? <ActionIcon size={14} aria-hidden="true" /> : null}
          {action.label}
        </button>
      ) : null}
    </div>
  );
}
