import { resolveDrawingType } from '@tickerglass/engine';
import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import type { Locale } from '../i18n';
import { MOBILE_QUERY } from '../ui/useMediaQuery';

/** Sections of the Navigator panel, in rail order. */
export const NAV_SECTIONS = [
  'watchlist',
  'alerts',
  /** Daily market digests: the sent ones, and when and where they are sent. */
  'digest',
  /** Market-wide earnings and ex-dividend dates. */
  'calendar',
  /** Alert fires, news and corporate events in one feed (replaced 'events' and 'news'). */
  'timeline',
  /** Financial statements, valuation history and peers of the chart symbol. */
  'fundamentals',
  /** Option chain and implied volatility of the chart symbol. */
  'options',
  /** Order book (Level 2) and recent trades of the chart symbol. */
  'orderFlow',
  'notes',
  'objectTree',
  'dataWindow',
  /** Strategy tester: rules, settings and the last backtest report. */
  'strategy',
  /** Portfolio: holdings, activity, performance and the trade journal. */
  'portfolio',
  /** Ask AI: questions about the chart to a local model (only when the server has it on). */
  'ai',
  /** Paper trades of the running replay (only while replaying; never saved). */
  'replayTrading',
] as const;
export type NavSection = (typeof NAV_SECTIONS)[number];

/** Sections that also have a workspace size, filling the window left of the rail. */
export const WIDE_SECTIONS: readonly NavSection[] = [
  'calendar',
  'fundamentals',
  'options',
  'orderFlow',
  'strategy',
  'portfolio',
];
/** @deprecated Alias of `NavSection`, kept for one phase. */
export type RightPanel = NavSection;

/** Content of the Inspector (transient; never saved). */
export interface InspectorState {
  view: 'symbol' | 'drawing' | 'indicator';
  id?: string;
  /** Drawing settings: the tab to start on, and whether to start naming a template. */
  tab?: 'style' | 'text' | 'coordinates' | 'visibility';
  saveTemplate?: boolean;
}

export type DialogId =
  | 'symbolSearch'
  | 'compare'
  | 'indicators'
  | 'settings'
  | 'commandPalette'
  | 'goToDate'
  | 'intervalInput'
  | 'shortcuts'
  | 'loadLayout'
  | 'dataTransfer'
  | 'alert'
  | 'scriptEditor'
  | 'dataSource'
  | 'positionSize'
  | 'planTrade'
  | 'watchlistReview'
  | 'desktopUpdate';

/** Drawing tool ids are defined by the left toolbar (Phase 6 implements them). */
export type DrawingToolId = string;

/**
 * Screens shown over the chart. `'charts'` is the normal state; the others fill the window
 * between the top bar and the rail, or sit docked beside the chart (`screenDocked`). Phones show
 * them over the whole window. Transient; never saved.
 */
export type ScreenId = 'charts' | 'watchlists' | 'screener' | 'overview';

interface UiState {
  /** Interface language (messages in i18n/; only English for now). */
  locale: Locale;
  /** The Navigator panel is expanded (its rail is always visible). */
  navOpen: boolean;
  /**
   * Phone layout: the Navigator panel is shown as a sheet over the chart (transient; never
   * saved or synced, so a phone always starts with the chart uncovered). On phones the
   * Navigator actions below drive this instead of `navOpen`.
   */
  navSheet: boolean;
  /** Section shown by the Navigator (remembered while collapsed). */
  navSection: NavSection;
  /** Widths the user chose per section, in px; others use the section's default. */
  navWidths: Partial<Record<NavSection, number>>;
  /** Sections that can (WIDE_SECTIONS) use their workspace size. Desktop only; not saved. */
  navWide: boolean;
  /** The open screen sits beside the chart instead of over it. Desktop only; not saved. */
  screenDocked: boolean;
  /** Width of the Inspector in px. */
  inspectorWidth: number;
  /** What the Inspector shows; null while it is hidden. Not saved. */
  inspector: InspectorState | null;
  /** The drawing tool rail on the right edge is collapsed to zero width. */
  toolRailHidden: boolean;
  /** Phone layout: the drawing tool strip is shown over the chart (transient; never saved). */
  mobileToolsOpen: boolean;
  dialog: DialogId | null;
  /** Payload for the open dialog (e.g. initial search text). */
  dialogArg: unknown;
  /** The full-window screen on top of the chart shell (`'charts'` = none). Not saved. */
  screen: ScreenId;
  activeTool: DrawingToolId; // 'cursor' | 'cross' | 'dot' | 'arrow' | drawing tool id
  /** Last used tool per toolbar group, shown on the group button. */
  groupTools: Record<string, DrawingToolId>;
  favoriteTools: DrawingToolId[];
  showFavoritesBar: boolean;
  stayInDrawingMode: boolean;
  /** New drawings are created synced to all symbols (scope 'all'). */
  syncNewDrawings: boolean;
  lockAll: boolean;
  hideAll: boolean;
  /** Legacy (before Phase 7): the general note, now in persist/notes. Read once to seed it. */
  notes: string;
  /** Open `section`, or collapse the Navigator if it is the open one. */
  toggleNav: (section: NavSection) => void;
  /** Open the Navigator on `section`. */
  showNav: (section: NavSection) => void;
  setNavOpen: (open: boolean) => void;
  /** Workspace size on or off, for every section that has one. */
  setNavWide: (wide: boolean) => void;
  setScreenDocked: (docked: boolean) => void;
  setNavWidth: (section: NavSection, w: number) => void;
  /** Back to the section's default width. */
  resetNavWidth: (section: NavSection) => void;
  setInspectorWidth: (w: number) => void;
  openInspector: (
    view: InspectorState['view'],
    id?: string,
    opts?: Pick<InspectorState, 'tab' | 'saveTemplate'>,
  ) => void;
  closeInspector: () => void;
  toggleToolRail: () => void;
  toggleMobileTools: () => void;
  openDialog: (id: DialogId, arg?: unknown) => void;
  closeDialog: () => void;
  /** Show a full-window screen (idempotent). */
  openScreen: (id: Exclude<ScreenId, 'charts'>) => void;
  /** Return to the chart shell. */
  closeScreen: () => void;
  set: (patch: Partial<UiState>) => void;
}

/** Persisted `tickerglass-ui` version: 6 = Hotlists moved to Market, 1 = renamed drawing tool ids, 2 = bottom dock and tool rail, 3 = Navigator, 4 = Timeline (News and Events merged), 5 = a width per Navigator section. */
export const UI_STORE_VERSION = 6;

/** The one shared width before version 5; a saved width equal to it was never chosen. */
const OLD_DEFAULT_NAV_WIDTH = 260;
export const MIN_NAV_WIDTH = 200;
export const MAX_NAV_WIDTH = 480;
export const DEFAULT_INSPECTOR_WIDTH = 300;
export const MIN_INSPECTOR_WIDTH = 260;
export const MAX_INSPECTOR_WIDTH = 480;

/** Phone layout is on (MOBILE_QUERY); false outside a browser. */
const isPhone = (): boolean =>
  typeof window !== 'undefined' &&
  typeof window.matchMedia === 'function' &&
  window.matchMedia(MOBILE_QUERY).matches;

export const clamp = (v: number, lo: number, hi: number) =>
  Math.max(lo, Math.min(hi, Math.round(v)));

/** Add the tool rail field to preferences saved before version 2. */
export function migrateDockDefaults<T extends object>(state: T): T {
  const s = state as { toolRailHidden?: unknown; [k: string]: unknown };
  return {
    ...s,
    toolRailHidden: typeof s.toolRailHidden === 'boolean' ? s.toolRailHidden : false,
  } as unknown as T;
}

const isNavSection = (v: unknown): v is NavSection =>
  typeof v === 'string' && (NAV_SECTIONS as readonly string[]).includes(v);

/** Sections folded into others; the saved section opens its replacement. */
const RENAMED_SECTIONS: Record<string, NavSection> = {
  news: 'timeline',
  events: 'timeline',
  // Hotlists moved into the Market screen.
  hotlists: 'watchlist',
};

/**
 * Replace the bottom dock fields (`rightPanel`, `dockTab`, `dockHeight`, `rightWidth`)
 * with the Navigator ones. The removed details panel and the replay trading panel
 * (which only exists while replaying) fall back to the watchlist. Idempotent.
 */
export function migrateNavigator<T extends object>(state: T): T {
  const {
    rightPanel,
    dockTab,
    dockHeight: _h,
    rightWidth: _w,
    ...s
  } = state as {
    rightPanel?: unknown;
    dockTab?: unknown;
    dockHeight?: unknown;
    rightWidth?: unknown;
    [k: string]: unknown;
  };
  if (typeof s.navSection === 'string')
    return (RENAMED_SECTIONS[s.navSection]
      ? { ...s, navSection: RENAMED_SECTIONS[s.navSection] }
      : s) as unknown as T;
  const raw = rightPanel ?? dockTab ?? 'watchlist';
  const src = typeof raw === 'string' ? (RENAMED_SECTIONS[raw] ?? raw) : raw;
  return {
    ...s,
    navSection: isNavSection(src) && src !== 'replayTrading' ? src : 'watchlist',
    navOpen: 'rightPanel' in state ? rightPanel != null : true,
  } as unknown as T;
}

/** Valid entries of saved per-section widths, clamped to the allowed range. */
export function parseNavWidths(value: unknown): Partial<Record<NavSection, number>> {
  const out: Partial<Record<NavSection, number>> = {};
  if (typeof value !== 'object' || value === null) return out;
  for (const [k, w] of Object.entries(value))
    if (isNavSection(k) && typeof w === 'number' && Number.isFinite(w))
      out[k] = clamp(w, MIN_NAV_WIDTH, MAX_NAV_WIDTH);
  return out;
}

/**
 * Replace the shared `navWidth` with `navWidths`. A width the user had changed stays with the
 * section that was open; every other section starts at its own default. Idempotent.
 */
export function migrateNavWidths<T extends object>(state: T): T {
  if (!('navWidth' in state)) return state;
  const { navWidth, ...s } = state as { navWidth?: unknown; [k: string]: unknown };
  if ('navWidths' in s || typeof navWidth !== 'number' || navWidth === OLD_DEFAULT_NAV_WIDTH)
    return s as unknown as T;
  if (!isNavSection(s.navSection)) return s as unknown as T;
  return { ...s, navWidths: parseNavWidths({ [s.navSection]: navWidth }) } as unknown as T;
}

/** Map renamed tool ids in stored toolbar preferences to the current ones. */
export function migrateToolIds<T extends object>(state: T): T {
  const s = state as {
    activeTool?: unknown;
    groupTools?: unknown;
    favoriteTools?: unknown;
  };
  const out: typeof s = { ...s };
  if (typeof s.activeTool === 'string') out.activeTool = resolveDrawingType(s.activeTool);
  if (typeof s.groupTools === 'object' && s.groupTools !== null && !Array.isArray(s.groupTools))
    out.groupTools = Object.fromEntries(
      Object.entries(s.groupTools).map(([group, tool]) => [
        group,
        typeof tool === 'string' ? resolveDrawingType(tool) : tool,
      ]),
    );
  if (Array.isArray(s.favoriteTools))
    out.favoriteTools = [
      ...new Set(
        s.favoriteTools.map((tool) => (typeof tool === 'string' ? resolveDrawingType(tool) : tool)),
      ),
    ];
  return out as T;
}

/** The saved part of the store: no dialog, screen, Inspector or phone tool strip state, no replay trading section. */
export function partializeUi({
  dialog: _d,
  dialogArg: _a,
  screen: _s,
  inspector: _i,
  mobileToolsOpen: _m,
  navSheet: _n,
  navWide: _w,
  screenDocked: _sd,
  ...rest
}: UiState): Omit<
  UiState,
  | 'dialog'
  | 'dialogArg'
  | 'screen'
  | 'inspector'
  | 'mobileToolsOpen'
  | 'navSheet'
  | 'navWide'
  | 'screenDocked'
> {
  return {
    ...rest,
    // The trading panel only exists while replaying.
    navSection: rest.navSection === 'replayTrading' ? 'watchlist' : rest.navSection,
  };
}

export const useUiStore = create<UiState>()(
  persist(
    (set) => ({
      locale: 'en',
      navOpen: true,
      navSheet: false,
      navSection: 'watchlist',
      navWidths: {},
      navWide: false,
      screenDocked: false,
      inspectorWidth: DEFAULT_INSPECTOR_WIDTH,
      inspector: null,
      toolRailHidden: false,
      mobileToolsOpen: false,
      dialog: null,
      dialogArg: undefined,
      screen: 'charts',
      activeTool: 'cross',
      groupTools: {},
      favoriteTools: [],
      showFavoritesBar: false,
      stayInDrawingMode: false,
      syncNewDrawings: false,
      lockAll: false,
      hideAll: false,
      notes: '',
      // Phones toggle the sheet only, leaving the synced desktop preference alone.
      toggleNav: (section) =>
        set((s) =>
          isPhone()
            ? s.navSheet && s.navSection === section
              ? { navSheet: false }
              : { navSheet: true, navSection: section }
            : s.screen === 'charts' && s.navOpen && s.navSection === section
              ? { navOpen: false }
              : { navOpen: true, navSection: section, screen: 'charts' },
        ),
      showNav: (section) =>
        set(
          isPhone()
            ? { navSheet: true, navSection: section }
            : { navOpen: true, navSection: section, screen: 'charts' },
        ),
      setNavWide: (navWide) => set({ navWide }),
      setScreenDocked: (screenDocked) => set({ screenDocked }),
      setNavOpen: (open) => set(open ? { navOpen: true } : { navOpen: false, navSheet: false }),
      setNavWidth: (section, w) =>
        set((s) => ({
          navWidths: { ...s.navWidths, [section]: clamp(w, MIN_NAV_WIDTH, MAX_NAV_WIDTH) },
        })),
      resetNavWidth: (section) =>
        set((s) => {
          const { [section]: _, ...navWidths } = s.navWidths;
          return { navWidths };
        }),
      setInspectorWidth: (w) =>
        set({ inspectorWidth: clamp(w, MIN_INSPECTOR_WIDTH, MAX_INSPECTOR_WIDTH) }),
      openInspector: (view, id, opts) =>
        set({ inspector: { view, ...(id === undefined ? {} : { id }), ...opts } }),
      closeInspector: () => set({ inspector: null }),
      toggleToolRail: () => set((s) => ({ toolRailHidden: !s.toolRailHidden })),
      toggleMobileTools: () => set((s) => ({ mobileToolsOpen: !s.mobileToolsOpen })),
      openDialog: (id, arg) => set({ dialog: id, dialogArg: arg }),
      closeDialog: () => set({ dialog: null, dialogArg: undefined }),
      openScreen: (screen) => set({ screen }),
      closeScreen: () => set({ screen: 'charts' }),
      set: (patch) => set(patch),
    }),
    {
      name: 'tickerglass-ui',
      version: UI_STORE_VERSION,
      // The persisted shape is the `partialize` result; unknown fields pass through untouched.
      migrate: (persisted) =>
        migrateNavWidths(
          migrateNavigator(migrateDockDefaults(migrateToolIds((persisted ?? {}) as object))),
        ) as never,
      partialize: partializeUi,
    },
  ),
);
