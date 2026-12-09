import { ScanSearch } from 'lucide-react';
import { useState, type KeyboardEvent } from 'react';
import { commands } from '../commands/registry';
import { useAlerts } from '../alerts/store';
import { useT } from '../i18n';
import { useUiStore } from '../store/ui';
import type { SectionDef } from './sections';

interface Props {
  sections: SectionDef[];
  /** Section whose panel is open, or null while collapsed. */
  active: string | null;
  /** Vertical rail (desktop) or horizontal bottom tab bar (phones). */
  orientation?: 'vertical' | 'horizontal';
}

/** Vertical tablist: one icon button per section; always visible. */
export function NavRail({ sections, active, orientation = 'vertical' }: Props) {
  const t = useT();
  const unread = useAlerts((s) => s.unread);
  const createdSeq = useAlerts((s) => s.createdSeq);
  // Only creations after mount pop the icon.
  const [mountSeq] = useState(createdSeq);
  const toggleNav = useUiStore((s) => s.toggleNav);

  const nextKey = orientation === 'vertical' ? 'ArrowDown' : 'ArrowRight';
  const prevKey = orientation === 'vertical' ? 'ArrowUp' : 'ArrowLeft';
  /** Up/Down (Left/Right when horizontal)/Home/End move between tabs; an open panel follows the focused tab. */
  const onKeyDown = (e: KeyboardEvent<HTMLButtonElement>, index: number) => {
    const last = sections.length - 1;
    const next =
      e.key === nextKey
        ? index === last
          ? 0
          : index + 1
        : e.key === prevKey
          ? index === 0
            ? last
            : index - 1
          : e.key === 'Home'
            ? 0
            : e.key === 'End'
              ? last
              : -1;
    const target = sections[next];
    if (!target) return;
    e.preventDefault();
    if (active) useUiStore.getState().showNav(target.id);
    // Focus after the roving tabindex has moved with the selection.
    requestAnimationFrame(() =>
      document.querySelector<HTMLElement>(`#nav-tab-${target.id}`)?.focus(),
    );
  };

  // The screener is its own full-window surface, not a panel section: its rail
  // entry sits between the watchlist and alerts tabs and opens the screen.
  const screenerLabel = t('nav.openScreener');
  const screenerEntry = (
    <button
      key="screener-entry"
      type="button"
      className="nav-tab nav-screener"
      aria-label={screenerLabel}
      tabIndex={0}
      data-testid="nav-open-screener"
      data-tip={orientation === 'vertical' ? screenerLabel : undefined}
      data-tip-side="left"
      onClick={() => commands.execute('view.screener')}
    >
      <ScanSearch size={18} strokeWidth={1.6} />
    </button>
  );

  return (
    <div
      className="nav-rail"
      role="tablist"
      aria-label={t('nav.panels')}
      aria-orientation={orientation}
    >
      {sections.map((s, i) => {
        const Icon = s.icon;
        const selected = active === s.id;
        const label = t(s.title);
        const tab = (
          <button
            key={s.id}
            type="button"
            role="tab"
            id={`nav-tab-${s.id}`}
            className={`nav-tab${selected ? ' active' : ''}`}
            aria-label={label}
            aria-selected={selected}
            aria-controls={selected ? 'nav-panel' : undefined}
            tabIndex={selected || (!active && i === 0) ? 0 : -1}
            data-panel={s.id}
            data-tip={orientation === 'vertical' ? label : undefined}
            data-tip-side="left"
            onClick={() => toggleNav(s.id)}
            onKeyDown={(e) => onKeyDown(e, i)}
          >
            {s.id === 'alerts' && createdSeq !== mountSeq ? (
              <span key={createdSeq} className="nav-pop">
                <Icon size={18} strokeWidth={1.6} />
              </span>
            ) : (
              <Icon size={18} strokeWidth={1.6} />
            )}
            {s.id === 'alerts' && unread ? (
              <span
                className="rs-badge rs-icon-badge"
                aria-label={t('nav.unread', { count: unread })}
              >
                {unread > 99 ? '99+' : unread}
              </span>
            ) : null}
          </button>
        );
        // The screener entry lands right after the watchlist tab.
        return s.id === 'watchlist' ? [tab, screenerEntry] : tab;
      })}
    </div>
  );
}
