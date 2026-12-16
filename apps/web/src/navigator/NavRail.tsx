import { LayoutDashboard, ScanSearch } from 'lucide-react';
import { Fragment, useState, type KeyboardEvent } from 'react';
import { commands } from '../commands/registry';
import { useAlerts } from '../alerts/store';
import { useT } from '../i18n';
import { useUiStore } from '../store/ui';
import { RailLabel } from './RailLabel';
import type { SectionDef } from './sections';

interface Props {
  sections: SectionDef[];
  /** Section whose panel is open, or null while collapsed. */
  active: string | null;
  /** Vertical rail (desktop) or horizontal bottom tab bar (phones). */
  orientation?: 'vertical' | 'horizontal';
}

/**
 * Vertical tablist: one icon button per section, in captioned groups; always visible. Names and
 * descriptions show when the surrounding `RailFlyout` expands.
 */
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
      type="button"
      className="nav-tab nav-screener"
      aria-label={screenerLabel}
      tabIndex={0}
      aria-describedby="nav-desc-screener"
      data-testid="nav-open-screener"
      onClick={() => commands.execute('view.screener')}
    >
      <RailLabel
        name={t('nav.screener')}
        description={t('nav.desc.screener')}
        descriptionId="nav-desc-screener"
      />
      <span className="nav-icon">
        <ScanSearch size={18} strokeWidth={1.6} />
      </span>
    </button>
  );

  const overviewLabel = t('nav.openOverview');
  const overviewEntry = (
    <button
      type="button"
      className="nav-tab nav-overview"
      aria-label={overviewLabel}
      tabIndex={0}
      aria-describedby="nav-desc-overview"
      data-testid="nav-open-overview"
      onClick={() => commands.execute('view.overview')}
    >
      <RailLabel
        name={t('nav.overview')}
        description={t('nav.desc.overview')}
        descriptionId="nav-desc-overview"
      />
      <span className="nav-icon">
        <LayoutDashboard size={18} strokeWidth={1.6} />
      </span>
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
        const descriptionId = `nav-desc-${s.id}`;
        return (
          <Fragment key={s.id}>
            {s.group !== sections[i - 1]?.group ? (
              <div className="nav-group" aria-hidden="true">
                <span>{t(`nav.group.${s.group}`)}</span>
              </div>
            ) : null}
            <button
              type="button"
              role="tab"
              id={`nav-tab-${s.id}`}
              className={`nav-tab${selected ? ' active' : ''}`}
              aria-label={label}
              aria-describedby={descriptionId}
              aria-selected={selected}
              aria-controls={selected ? 'nav-panel' : undefined}
              tabIndex={selected || (!active && i === 0) ? 0 : -1}
              data-panel={s.id}
              onClick={() => toggleNav(s.id)}
              onKeyDown={(e) => onKeyDown(e, i)}
            >
              <RailLabel
                name={label}
                description={t(s.description)}
                descriptionId={descriptionId}
              />
              <span className="nav-icon">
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
              </span>
            </button>
            {/* The screener entry lands right after the watchlist tab. */}
            {s.id === 'watchlist' ? screenerEntry : null}
            {s.id === 'watchlist' ? overviewEntry : null}
          </Fragment>
        );
      })}
    </div>
  );
}
