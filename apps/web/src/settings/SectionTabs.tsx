import { useRef, useState, type CSSProperties, type ReactNode } from 'react';
import './server.css';

/**
 * Sections inside one Settings tab, picked with a pill track. One mounts (and loads) when it is
 * first opened and stays mounted, so a half-typed field and a running job's progress survive
 * looking at another one.
 */
export function SectionTabs<Id extends string>({
  prefix,
  label,
  sections,
  value,
  onChange,
}: {
  /** Starts the element ids; unique per picker. */
  prefix: string;
  /** Names the picker for screen readers. */
  label: string;
  sections: readonly { id: Id; label: string; content: ReactNode }[];
  value: Id;
  onChange: (id: Id) => void;
}) {
  const tabs = useRef<HTMLDivElement>(null);
  const [opened, setOpened] = useState<readonly Id[]>([value]);
  if (!opened.includes(value)) setOpened([...opened, value]);
  const at = sections.findIndex((s) => s.id === value);

  const pick = (index: number, focus = false) => {
    const next = sections[(index + sections.length) % sections.length]!;
    onChange(next.id);
    tabs.current?.closest('.dlg-settings-content')?.scrollTo(0, 0);
    if (focus) tabs.current?.querySelector<HTMLElement>(`#${prefix}-tab-${next.id}`)?.focus();
  };

  return (
    <>
      <div
        ref={tabs}
        className="srv-tabs"
        role="tablist"
        aria-label={label}
        style={{ '--n': sections.length, '--at': at } as CSSProperties}
        onKeyDown={(e) => {
          if (e.key === 'ArrowRight') pick(at + 1, true);
          else if (e.key === 'ArrowLeft') pick(at - 1, true);
        }}
      >
        {sections.map((s, i) => (
          <button
            key={s.id}
            type="button"
            role="tab"
            id={`${prefix}-tab-${s.id}`}
            aria-selected={s.id === value}
            aria-controls={`${prefix}-panel-${s.id}`}
            tabIndex={s.id === value ? 0 : -1}
            onClick={() => pick(i)}
          >
            {s.label}
          </button>
        ))}
      </div>
      {sections.map((s) => (
        <div
          key={s.id}
          // Animated when shown: `hidden` is display: none, so the entrance replays by itself.
          className="io-enter"
          role="tabpanel"
          id={`${prefix}-panel-${s.id}`}
          aria-labelledby={`${prefix}-tab-${s.id}`}
          hidden={s.id !== value}
        >
          {opened.includes(s.id) ? s.content : null}
        </div>
      ))}
    </>
  );
}
