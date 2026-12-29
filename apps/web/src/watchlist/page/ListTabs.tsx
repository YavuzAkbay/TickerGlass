import { Plus } from 'lucide-react';
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { commands } from '../../commands/registry';
import { useT } from '../../i18n';
import { flagLabel } from '../../sidebar/watchlist/rowMenu';
import { justAddedKey, useJustAdded } from '../justAdded';
import { isFlagRef, sortedLists } from '../model';
import { useWatchlistStore } from '../store';
import { flagRef, type FlagColor, type ListRef } from '../types';
import { listTabMenu } from './listTabActions';
import { tabKeyTarget } from './tabNav';

interface Tab {
  ref: ListRef;
  name: string;
  count: number;
  color: FlagColor | null;
}

interface Props {
  active: ListRef | null;
  onPick: (ref: ListRef) => void;
}

/** Which sides of a sideways scroller still hide something. */
function useOverflow(el: HTMLElement | null, key: string): { left: boolean; right: boolean } {
  const [more, setMore] = useState({ left: false, right: false });
  useLayoutEffect(() => {
    if (!el) return;
    const measure = () => {
      const left = el.scrollLeft > 1;
      const right = el.scrollLeft + el.clientWidth < el.scrollWidth - 1;
      setMore((m) => (m.left === left && m.right === right ? m : { left, right }));
    };
    measure();
    el.addEventListener('scroll', measure, { passive: true });
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure);
    observer?.observe(el);
    return () => {
      el.removeEventListener('scroll', measure);
      observer?.disconnect();
    };
  }, [el, key]);
  return more;
}

/** All lists and used flag lists as plain text tabs, with per-list symbol counts. */
export function ListTabs({ active, onPick }: Props) {
  const t = useT();
  const lists = useWatchlistStore((s) => s.lists);
  const flags = useWatchlistStore((s) => s.flags);
  const justAdded = useJustAdded();

  const tabs = useMemo<Tab[]>(() => {
    const out: Tab[] = sortedLists(lists).map((l) => ({
      ref: l.id,
      name: l.name,
      count: l.items.reduce((n, i) => (i.type === 'symbol' ? n + 1 : n), 0),
      color: null,
    }));
    const counts = new Map<FlagColor, number>();
    for (const f of Object.values(flags)) counts.set(f.color, (counts.get(f.color) ?? 0) + 1);
    for (const c of [...counts.keys()].sort() as FlagColor[])
      out.push({ ref: flagRef(c), name: flagLabel(c), count: counts.get(c) ?? 0, color: c });
    return out;
  }, [lists, flags]);

  // Roving tabindex: one tab stop (the active tab, else the first); arrows move within.
  const els = useRef(new Map<ListRef, HTMLButtonElement>());
  const stop = tabs.some((tab) => tab.ref === active) ? active : (tabs[0]?.ref ?? null);
  const [scroller, setScroller] = useState<HTMLDivElement | null>(null);
  const more = useOverflow(scroller, tabs.map((tab) => `${tab.name}${tab.count}`).join());
  useEffect(() => {
    if (active) els.current.get(active)?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
  }, [active, scroller]);
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const from = (e.target as HTMLElement).closest('[role="tab"]')?.getAttribute('data-ref');
    const nav = tabKeyTarget(
      tabs.findIndex((tab) => tab.ref === from),
      tabs.length,
      e.key,
    );
    if (nav === null) return;
    e.preventDefault();
    const next = tabs[nav];
    if (!next) return;
    els.current.get(next.ref)?.focus();
    onPick(next.ref);
  };

  return (
    <div
      ref={setScroller}
      className="wlp-tabs"
      data-testid="wlp-tabs"
      data-more-left={more.left || undefined}
      data-more-right={more.right || undefined}
    >
      <div
        role="tablist"
        className="wlp-tablist"
        aria-label={t('wlp.listsLabel')}
        onKeyDown={onKeyDown}
      >
        {tabs.map((tab) => (
          <button
            key={tab.ref}
            ref={(el) => {
              if (el) els.current.set(tab.ref, el);
              else els.current.delete(tab.ref);
            }}
            type="button"
            role="tab"
            data-ref={tab.ref}
            tabIndex={tab.ref === stop ? 0 : -1}
            aria-selected={tab.ref === active}
            className={`wlp-tab${tab.ref === active ? ' active' : ''}`}
            data-testid={`wlp-tab-${tab.name}`}
            onClick={() => onPick(tab.ref)}
            onContextMenu={(e) => {
              e.preventDefault();
              listTabMenu(tab, !isFlagRef(tab.ref), e.clientX, e.clientY, onPick);
            }}
          >
            {tab.color ? (
              <span
                className="wlp-tab-dot"
                style={{ background: `var(--wl-flag-${tab.color})` }}
                aria-hidden="true"
              />
            ) : null}
            <span className="wlp-tab-name">{tab.name}</span>
            {/* A symbol was just added: the count settles in (position and opacity only). */}
            {[...justAdded].some((k) => k.startsWith(justAddedKey(tab.ref, ''))) ? (
              <span key="tick" className="wlp-tab-count wlp-tab-tick rs-num">
                {tab.count}
              </span>
            ) : (
              <span key="idle" className="wlp-tab-count rs-num">
                {tab.count}
              </span>
            )}
          </button>
        ))}
      </div>
      <button
        type="button"
        className="wlp-tab-new"
        aria-label={t('wlp.newList')}
        title={t('wlp.newList')}
        onClick={() => commands.execute('watchlist.create')}
      >
        <Plus size={14} />
      </button>
    </div>
  );
}
