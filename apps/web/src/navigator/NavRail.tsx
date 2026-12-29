import { Ellipsis, Globe, ScanSearch } from 'lucide-react';
import { Fragment, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';
import { commands } from '../commands/registry';
import { useAlerts } from '../alerts/store';
import { useDigestUnread } from '../digest/store';
import { useT } from '../i18n';
import { useUiStore } from '../store/ui';
import { Menu, type MenuItem } from '../ui/Menu';
import { Popover } from '../ui/Popover';
import { phoneTabs } from './phoneTabs';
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
 * descriptions show when the surrounding `RailFlyout` expands. Horizontal (phones): the tabs
 * that fit, the most used first, plus "More" with every section.
 */
export function NavRail({ sections, active, orientation = 'vertical' }: Props) {
  const t = useT();
  const unread = useAlerts((s) => s.unread);
  const newDigest = useDigestUnread((s) => s.unread);
  const createdSeq = useAlerts((s) => s.createdSeq);
  // Only creations after mount pop the icon.
  const [mountSeq] = useState(createdSeq);
  const toggleNav = useUiStore((s) => s.toggleNav);
  const screen = useUiStore((s) => s.screen);
  const phone = orientation === 'horizontal';
  const rail = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const [more, setMore] = useState<HTMLButtonElement | null>(null);
  const [moreOpen, setMoreOpen] = useState(false);
  useLayoutEffect(() => {
    const el = rail.current;
    if (!phone || !el) return;
    const measure = () => setWidth(el.clientWidth);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [phone]);

  // The screener and overview are their own full-window surfaces: entries, not panel tabs.
  const ids = sections.map((s) => s.id);
  const railOrder = ids.flatMap((id) =>
    id === 'watchlist' ? ['overview' as const, id, 'screener' as const] : [id],
  );
  const { order, shown } = phone
    ? phoneTabs(railOrder, width)
    : { order: railOrder, shown: railOrder.length };
  const visible = order.slice(0, shown);
  const byId = new Map(sections.map((s) => [s.id, s]));
  const tabs = visible.flatMap((id) => byId.get(id as SectionDef['id']) ?? []);
  const overflow = shown < order.length;

  const nextKey = orientation === 'vertical' ? 'ArrowDown' : 'ArrowRight';
  const prevKey = orientation === 'vertical' ? 'ArrowUp' : 'ArrowLeft';
  /** Up/Down (Left/Right when horizontal)/Home/End move between tabs; an open panel follows the focused tab. */
  const onKeyDown = (e: KeyboardEvent<HTMLButtonElement>, index: number) => {
    const last = tabs.length - 1;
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
    const target = tabs[next];
    if (!target) return;
    e.preventDefault();
    if (active) useUiStore.getState().showNav(target.id);
    // Focus after the roving tabindex has moved with the selection.
    requestAnimationFrame(() =>
      document.querySelector<HTMLElement>(`#nav-tab-${target.id}`)?.focus(),
    );
  };

  // The screener is its own full-window surface, not a panel section: its rail
  // entry sits between the watchlist and alerts tabs and toggles the screen.
  const screenerLabel = t('nav.openScreener');
  const screenerEntry = (
    <button
      type="button"
      className={`nav-tab nav-screener${screen === 'screener' ? ' active' : ''}`}
      aria-current={screen === 'screener' ? 'page' : undefined}
      aria-label={screenerLabel}
      tabIndex={0}
      aria-describedby="nav-desc-screener"
      data-testid="nav-open-screener"
      onClick={() =>
        commands.execute(screen === 'screener' ? 'view.screener.close' : 'view.screener')
      }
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
      className={`nav-tab nav-overview${screen === 'overview' ? ' active' : ''}`}
      aria-current={screen === 'overview' ? 'page' : undefined}
      aria-label={overviewLabel}
      tabIndex={0}
      aria-describedby="nav-desc-overview"
      data-testid="nav-open-overview"
      onClick={() =>
        commands.execute(screen === 'overview' ? 'view.overview.close' : 'view.overview')
      }
    >
      <RailLabel
        name={t('nav.overview')}
        description={t('nav.desc.overview')}
        descriptionId="nav-desc-overview"
      />
      <span className="nav-icon">
        <Globe size={18} strokeWidth={1.6} />
      </span>
    </button>
  );

  const tab = (s: SectionDef) => {
    const Icon = s.icon;
    const i = tabs.indexOf(s);
    const selected = active === s.id;
    const label = t(s.title);
    const descriptionId = `nav-desc-${s.id}`;
    return (
      <Fragment key={s.id}>
        {!phone && s.group !== sections[i - 1]?.group ? (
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
          tabIndex={selected || (!tabs.some((x) => x.id === active) && i === 0) ? 0 : -1}
          data-panel={s.id}
          onClick={() => toggleNav(s.id)}
          onKeyDown={(e) => onKeyDown(e, i)}
        >
          <RailLabel name={label} description={t(s.description)} descriptionId={descriptionId} />
          <span className="nav-icon">
            {s.id === 'alerts' && createdSeq !== mountSeq ? (
              <span key={createdSeq} className="nav-pop">
                <Icon size={18} strokeWidth={1.6} />
              </span>
            ) : (
              <Icon size={18} strokeWidth={1.6} />
            )}
            {s.id === 'digest' && newDigest ? (
              <span className="nav-dot" role="img" aria-label={t('nav.newDigest')} />
            ) : null}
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
      </Fragment>
    );
  };

  const menu: MenuItem[] = order.map((id) => {
    if (id === 'screener')
      return {
        label: t('nav.screener'),
        icon: ScanSearch,
        onSelect: () => commands.execute('view.screener'),
      };
    if (id === 'overview')
      return {
        label: t('nav.overview'),
        icon: Globe,
        onSelect: () => commands.execute('view.overview'),
      };
    const s = byId.get(id as SectionDef['id'])!;
    return {
      label: t(s.title),
      icon: s.icon,
      checked: active === s.id,
      onSelect: () => useUiStore.getState().showNav(s.id),
    };
  });
  const moreActive = overflow && active !== null && !(visible as string[]).includes(active);

  return (
    <div
      ref={rail}
      className="nav-rail"
      role="tablist"
      aria-label={t('nav.panels')}
      aria-orientation={orientation}
    >
      {visible.map((id) =>
        id === 'screener' ? (
          <Fragment key={id}>{screenerEntry}</Fragment>
        ) : id === 'overview' ? (
          <Fragment key={id}>{overviewEntry}</Fragment>
        ) : (
          tab(byId.get(id as SectionDef['id'])!)
        ),
      )}
      {overflow ? (
        <>
          <button
            ref={setMore}
            type="button"
            className={`nav-tab nav-more${moreActive ? ' active' : ''}`}
            aria-label={t('nav.moreSections')}
            aria-haspopup="menu"
            aria-expanded={moreOpen}
            aria-current={moreActive || undefined}
            onClick={() => setMoreOpen((o) => !o)}
          >
            <Ellipsis size={18} strokeWidth={1.6} />
            <span aria-hidden="true">{t('nav.more')}</span>
          </button>
          <Popover
            anchor={more}
            open={moreOpen}
            onClose={() => setMoreOpen(false)}
            ignore={[more]}
            className="nav-more-sheet"
            sheet
          >
            <Menu items={menu} onClose={() => setMoreOpen(false)} />
          </Popover>
        </>
      ) : null}
    </div>
  );
}
