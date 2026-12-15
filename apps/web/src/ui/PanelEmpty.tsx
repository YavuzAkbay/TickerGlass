import type { LucideIcon } from 'lucide-react';
import type { ReactNode } from 'react';
import '../sidebar/sidebar.css';

export interface PanelEmptyAction {
  label: string;
  onClick: () => void;
  icon?: LucideIcon;
  testId?: string;
}

function ActionButton({ action, primary }: { action: PanelEmptyAction; primary: boolean }) {
  const Icon = action.icon;
  return (
    <button
      type="button"
      className={`io-btn${primary ? ' io-btn-primary' : ''} rs-empty-btn`}
      data-testid={action.testId}
      onClick={action.onClick}
    >
      {Icon ? <Icon size={14} aria-hidden="true" /> : null}
      {action.label}
    </button>
  );
}

/** Empty state of a Navigator panel: badged icon, title, muted text, one primary button and
 * optional secondary ones. */
export function PanelEmpty({
  icon: Icon,
  title,
  text,
  action,
  secondary,
  testId,
}: {
  icon: LucideIcon;
  title: string;
  text?: ReactNode;
  action?: PanelEmptyAction;
  secondary?: PanelEmptyAction[];
  testId?: string | undefined;
}) {
  return (
    <div className="rs-empty" data-testid={testId}>
      <Icon aria-hidden="true" />
      <div className="rs-empty-title">{title}</div>
      {text ? <div className="rs-empty-text">{text}</div> : null}
      {action && !secondary?.length ? <ActionButton action={action} primary /> : null}
      {action && secondary?.length ? (
        <div className="rs-empty-actions">
          <ActionButton action={action} primary />
          {secondary.map((a) => (
            <ActionButton key={a.label} action={a} primary={false} />
          ))}
        </div>
      ) : null}
    </div>
  );
}
