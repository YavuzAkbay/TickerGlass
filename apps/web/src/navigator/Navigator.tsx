import { ChevronsRight, Maximize2, PencilRuler, Plus, X } from 'lucide-react';
import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import { commands } from '../commands/registry';
import { useT } from '../i18n';
import { selectAiEnabled, useAiStatus } from '../ai/store';
import { useIsAdmin } from '../auth/access';
import { useReplayStore } from '../replay/store';
import {
  MAX_NAV_WIDTH,
  MIN_NAV_WIDTH,
  useUiStore,
  WIDE_SECTIONS,
  type NavSection,
} from '../store/ui';
import { IconButton } from '../ui/IconButton';
import { useBackLayer } from '../ui/useBackLayer';
import { useCloseOnPick } from '../ui/useCloseOnPick';
import { useIsCoarsePointer, useIsMobile } from '../ui/useMediaQuery';
import { useSwipeDown } from '../ui/useSwipeDown';
import '../sidebar/sidebar.css';
import { DeskButton } from '../desk/DeskButton';
import { NavRail } from './NavRail';
import { RailFlyout } from './RailFlyout';
import { HeadSlotContext } from './headSlot';
import { HeadSymbol } from './HeadSymbol';
import { SECTIONS } from './sections';
import { SizeButton } from './SizeButton';
import './navigator.css';

const KEY_STEP = 16;

/** Phones: hide the sheet without touching the synced desktop `navOpen` preference. */
const closeSheet = () => useUiStore.getState().set({ navSheet: false });

/**
 * Right-hand navigator: an always-visible rail (expands over the content on hover or keyboard
 * focus) plus a resizable, collapsible section panel.
 * Phones (useIsMobile): the rail becomes the bottom tab bar (with the drawing tools toggle)
 * and the panel a bottom sheet over the chart, closed by its scrim or Escape.
 */
export function Navigator() {
  const t = useT();
  const mobile = useIsMobile();
  const coarse = useIsCoarsePointer();
  const toolsOpen = useUiStore((s) => s.mobileToolsOpen);
  const navOpen = useUiStore((s) => (mobile ? s.navSheet : s.navOpen));
  const navSection = useUiStore((s) => s.navSection);
  const navWidths = useUiStore((s) => s.navWidths);
  const replaying = useReplayStore((s) => s.status !== 'off');
  const screenOpen = useUiStore((s) => s.screen !== 'charts');
  const navWide = useUiStore((s) => s.navWide);
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  const drag = useRef<{ x: number; w: number } | null>(null);

  // Admins see Ask AI while it is off too: its panel offers to connect Ollama.
  const aiEnabled = useAiStatus(selectAiEnabled);
  const admin = useIsAdmin();
  const aiShown = aiEnabled || admin;
  // Learn once whether the server has Ask AI on (the rail hides the section otherwise).
  useEffect(() => {
    void useAiStatus.getState().refresh();
  }, []);

  const sections = SECTIONS.filter(
    (s) => (s.id !== 'replayTrading' || replaying) && (s.id !== 'ai' || aiShown),
  );
  const def = sections.find((s) => s.id === navSection) ?? sections[0];
  const open = navOpen && !!def;
  const sheet = mobile && open;
  const canWiden = !mobile && !!def && WIDE_SECTIONS.includes(def.id);
  const wide = canWiden && open && navWide;
  const perSymbol = def?.id === 'fundamentals' || def?.id === 'options' || def?.id === 'strategy';
  // The watchlist's list switcher takes the title's place, so there is one row, not two.
  const ownTitle = def?.id === 'watchlist';
  // The sheet's state, not `sheet`: it keeps its place in the Back order across widths.
  const navSheet = useUiStore((s) => s.navSheet);
  useBackLayer(navSheet, closeSheet);
  useCloseOnPick(sheet, closeSheet);
  const swipe = useSwipeDown(closeSheet);
  const width = def ? (navWidths[def.id] ?? def.defaultWidth) : 0;
  const setWidth = (w: number) => {
    if (def) useUiStore.getState().setNavWidth(def.id, w);
  };

  // The incoming section eases in on a tab change only (not on unrelated re-renders or when
  // the panel merely reopens). The class may stay on: dropping it replays nothing.
  const sectionId = def?.id ?? null;
  const [nav, setNav] = useState<{ id: NavSection | null; switched: boolean }>({
    id: sectionId,
    switched: false,
  });
  if (nav.id !== sectionId || (!open && nav.switched))
    setNav({ id: sectionId, switched: open && nav.id !== sectionId });
  const switched = nav.switched;

  // The sheet closes on Escape (anything with its own Escape handling goes first).
  useEffect(() => {
    if (!sheet) return;
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      if (useUiStore.getState().dialog) return;
      if ((e.target as Element | null)?.closest?.('[data-own-escape], .io-popover')) return;
      e.preventDefault();
      closeSheet();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [sheet]);

  // The workspace closes back to the docked size on Escape, after anything inside it that
  // handles the key itself.
  useEffect(() => {
    if (!wide || screenOpen) return;
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      if (useUiStore.getState().dialog) return;
      const target = e.target as Element | null;
      if (target?.closest?.('[data-own-escape], .io-popover, [data-modal-open], input, textarea'))
        return;
      useUiStore.getState().setNavWide(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [wide, screenOpen]);

  const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    drag.current = { x: e.clientX, w: width };
    e.currentTarget.setPointerCapture(e.pointerId);
  };
  const onPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    // The panel sits left of the rail: dragging its left edge leftwards widens it.
    if (drag.current) setWidth(drag.current.w - (e.clientX - drag.current.x));
  };
  const onPointerUp = () => {
    drag.current = null;
  };
  const onResizeKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'ArrowLeft') setWidth(width + KEY_STEP);
    else if (e.key === 'ArrowRight') setWidth(width - KEY_STEP);
    else return;
    e.preventDefault();
  };

  return (
    <nav
      className={`navigator${open ? ' open' : ''}${wide ? ' wide' : ''}`}
      aria-label={t('nav.panels')}
    >
      <div className="nav-rail-col">
        <RailFlyout enabled={!mobile && !coarse}>
          <div className="nav-desk-slot">
            <DeskButton />
          </div>
          <NavRail
            sections={sections}
            active={open && !screenOpen ? def.id : null}
            orientation={mobile ? 'horizontal' : 'vertical'}
          />
        </RailFlyout>
        {mobile ? (
          <div className="nav-draw-slot">
            <button
              type="button"
              className={`nav-tab nav-draw${toolsOpen ? ' active' : ''}`}
              aria-label={t('rail.drawingTools')}
              aria-pressed={toolsOpen}
              onClick={() => useUiStore.getState().toggleMobileTools()}
            >
              <PencilRuler size={18} strokeWidth={1.6} />
            </button>
          </div>
        ) : null}
      </div>
      {sheet ? (
        <div className="sheet-scrim nav-scrim" aria-hidden="true" onClick={closeSheet} />
      ) : null}
      {open ? (
        <section
          className={`nav-panel${sheet ? ' sheet' : ''}${ownTitle ? ' own-title' : ''}`}
          id="nav-panel"
          // Covered by (or giving its place to) an open screen; it keeps its state.
          inert={!mobile && screenOpen}
          role="tabpanel"
          // Phones: a section under "More" has no tab to be labelled by.
          aria-labelledby={mobile ? undefined : `nav-tab-${def.id}`}
          aria-label={mobile ? t(def.title) : undefined}
          style={mobile || wide ? undefined : { width }}
        >
          <header className="nav-head" {...(mobile ? swipe : {})}>
            <h2 key={def.id} className={`nav-title${switched ? ' nav-entering' : ''}`}>
              {t(def.title)}
            </h2>
            {perSymbol ? <HeadSymbol /> : null}
            <div className="nav-head-slot" ref={setSlot} />
            <div className="nav-actions">
              {def.id === 'watchlist' ? (
                <>
                  <IconButton
                    icon={Plus}
                    label={t('nav.addSymbol')}
                    className="rs-head-btn"
                    onClick={() => commands.execute('watchlist.searchAdd')}
                  />
                  <IconButton
                    icon={Maximize2}
                    label={t('nav.openWatchlists')}
                    className="rs-head-btn"
                    data-testid="nav-open-watchlists"
                    onClick={() => commands.execute('view.watchlists')}
                  />
                </>
              ) : null}
              {def.id === 'alerts' ? (
                <IconButton
                  icon={Plus}
                  label={t('topbar.alert')}
                  className="rs-head-btn"
                  onClick={() => commands.execute('alert.create', {})}
                />
              ) : null}
              {canWiden ? <SizeButton wide={wide} className="rs-head-btn" /> : null}
              <IconButton
                icon={mobile ? X : ChevronsRight}
                label={t('nav.collapse')}
                className="rs-head-btn"
                onClick={() => (mobile ? closeSheet() : useUiStore.getState().setNavOpen(false))}
              />
            </div>
          </header>
          <div className={`nav-body${switched ? ' nav-entering' : ''}`} key={def.id}>
            <HeadSlotContext.Provider value={mobile && !ownTitle ? null : slot}>
              {def.render()}
            </HeadSlotContext.Provider>
          </div>
          {mobile || wide ? null : (
            <div
              className="nav-resize"
              role="separator"
              aria-orientation="vertical"
              aria-label={t('nav.resize')}
              aria-valuenow={width}
              aria-valuemin={MIN_NAV_WIDTH}
              aria-valuemax={MAX_NAV_WIDTH}
              tabIndex={0}
              onPointerDown={onPointerDown}
              onPointerMove={onPointerMove}
              onPointerUp={onPointerUp}
              onPointerCancel={onPointerUp}
              onDoubleClick={() => useUiStore.getState().resetNavWidth(def.id)}
              onKeyDown={onResizeKey}
            />
          )}
        </section>
      ) : null}
    </nav>
  );
}
