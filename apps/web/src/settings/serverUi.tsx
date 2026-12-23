import { Loader2 } from 'lucide-react';
import type { ComponentType, ReactNode } from 'react';
import './server.css';

type Icon = ComponentType<{ size?: number; className?: string }>;

/** A button's icon that becomes a spinner while its action runs. */
export function BusyIcon({
  icon: Glyph,
  busy,
  size = 14,
}: {
  icon: Icon;
  busy: boolean;
  size?: number;
}) {
  return busy ? (
    <Loader2 size={size} className="io-spin" aria-hidden="true" />
  ) : (
    <Glyph size={size} />
  );
}

/** One bordered block of Settings → Server, with an optional heading above it. */
export function Group({
  title,
  testId,
  children,
}: {
  title?: string;
  testId?: string;
  children: ReactNode;
}) {
  return (
    <section className="srv-group" data-testid={testId}>
      {title ? <h3 className="srv-group-head">{title}</h3> : null}
      <div className="srv-card">{children}</div>
    </section>
  );
}

/** The block's lead line: icon tile, title with a detail under it, and its main action. */
export function Lead({
  icon: Glyph,
  title,
  detail,
  tone,
  children,
}: {
  icon: Icon;
  title: ReactNode;
  detail?: ReactNode;
  tone?: 'error' | undefined;
  children?: ReactNode;
}) {
  return (
    <div className="srv-lead">
      <span className={`srv-tile${tone ? ` srv-tile-${tone}` : ''}`} aria-hidden="true">
        <Glyph size={17} />
      </span>
      <div className="srv-lead-text">
        <span className="srv-lead-title">{title}</span>
        {detail ? <span className="srv-hint">{detail}</span> : null}
      </div>
      {children ? <div className="srv-lead-actions">{children}</div> : null}
    </div>
  );
}

/** A maintenance action: what it does on the left, its button on the right. */
export function ActionRow({
  title,
  hint,
  children,
}: {
  title: ReactNode;
  hint?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="srv-action">
      <div className="srv-lead-text">
        <span>{title}</span>
        {hint ? <span className="srv-hint">{hint}</span> : null}
      </div>
      {children}
    </div>
  );
}

/** A thin bar for "part of whole"; decorative, the numbers stand next to it. */
export function Meter({ value, max }: { value: number; max: number }) {
  const part = max > 0 ? Math.min(1, Math.max(0, value / max)) : 0;
  return (
    <div className="srv-meter" aria-hidden="true">
      <i style={{ width: `${part > 0 ? Math.max(part * 100, 1) : 0}%` }} />
    </div>
  );
}

/** An on/off setting; `label` names it for screen readers. */
export function Switch({
  label,
  checked,
  disabled,
  title,
  onChange,
}: {
  label: string;
  checked: boolean;
  disabled: boolean;
  title?: string | undefined;
  onChange: (on: boolean) => void;
}) {
  return (
    <input
      type="checkbox"
      role="switch"
      className="io-switch"
      aria-label={label}
      title={title}
      checked={checked}
      disabled={disabled}
      onChange={(e) => onChange(e.target.checked)}
    />
  );
}
