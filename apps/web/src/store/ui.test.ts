import { beforeEach, describe, expect, it } from 'vitest';
import {
  migrateNavigator,
  migrateNavWidths,
  NAV_SECTIONS,
  partializeUi,
  UI_STORE_VERSION,
  useUiStore,
} from './ui';
import { SETTING_DEFS } from '../persist/settingsSync';

const uiPrefs = SETTING_DEFS.find((d) => d.key === 'ui.prefs')!;

describe('migrateNavigator', () => {
  it('v2: closed dock with a remembered tab keeps the tab and stays closed', () => {
    const out = migrateNavigator({ rightPanel: null, dockTab: 'notes', dockHeight: 300 });
    expect(out).toEqual({ navOpen: false, navSection: 'notes' });
  });

  it('v2: open panel opens the navigator on that section', () => {
    const out = migrateNavigator({ rightPanel: 'alerts', dockTab: 'alerts', dockHeight: 260 });
    expect(out).toEqual({ navOpen: true, navSection: 'alerts' });
  });

  it('maps the removed details panel to the watchlist', () => {
    expect(migrateNavigator({ rightPanel: 'details' })).toMatchObject({
      navOpen: true,
      navSection: 'watchlist',
    });
    expect(migrateNavigator({ rightPanel: null, dockTab: 'details' })).toMatchObject({
      navOpen: false,
      navSection: 'watchlist',
    });
  });

  it('never persists the replay trading section', () => {
    expect(migrateNavigator({ rightPanel: 'replayTrading' })).toMatchObject({
      navOpen: true,
      navSection: 'watchlist',
    });
  });

  it('v1: drops rightWidth and opens by the old panel', () => {
    const out = migrateNavigator({ rightPanel: 'news', rightWidth: 300, activeTool: 'cross' });
    // News (like Events) now lives in the Timeline.
    expect(out).toEqual({
      navOpen: true,
      navSection: 'timeline',
      activeTool: 'cross',
    });
  });

  it('defaults to an open watchlist when no panel keys exist', () => {
    expect(migrateNavigator({})).toEqual({ navOpen: true, navSection: 'watchlist' });
  });

  it('ignores unknown section names', () => {
    expect(migrateNavigator({ rightPanel: 'bogus' })).toMatchObject({ navSection: 'watchlist' });
  });

  it('moves the old News and Events sections to the Timeline', () => {
    for (const old of ['news', 'events'])
      expect(migrateNavigator({ navOpen: true, navSection: old })).toEqual({
        navOpen: true,
        navSection: 'timeline',
      });
  });

  it('is idempotent and leaves migrated state alone', () => {
    const migrated = { navOpen: false, navSection: 'notes', navWidth: 300, inspectorWidth: 320 };
    expect(migrateNavigator(migrated)).toEqual(migrated);
    const once = migrateNavigator({ rightPanel: null, dockTab: 'notes' });
    expect(migrateNavigator(once)).toEqual(once);
  });
});

describe('migrateNavWidths', () => {
  it('v4: a changed width stays with the section that was open', () => {
    expect(migrateNavWidths({ navSection: 'notes', navWidth: 360 })).toEqual({
      navSection: 'notes',
      navWidths: { notes: 360 },
    });
  });

  it('v4: the old default width is dropped, so every section gets its own', () => {
    expect(migrateNavWidths({ navSection: 'notes', navWidth: 260 })).toEqual({
      navSection: 'notes',
    });
  });

  it('keeps existing per-section widths and is idempotent', () => {
    const state = { navSection: 'notes', navWidths: { options: 400 } };
    expect(migrateNavWidths({ ...state, navWidth: 300 })).toEqual(state);
    expect(migrateNavWidths(state)).toEqual(state);
  });
});

describe('ui store navigator', () => {
  beforeEach(() => {
    useUiStore.setState({
      navOpen: true,
      navSection: 'watchlist',
      navWidths: {},
      inspectorWidth: 300,
      inspector: null,
    });
  });

  it('is at version 6', () => {
    expect(UI_STORE_VERSION).toBe(6);
    expect(NAV_SECTIONS[0]).toBe('watchlist');
  });

  it('toggleNav opens a section, switches, and collapses the open one', () => {
    const s = () => useUiStore.getState();
    s().toggleNav('alerts');
    expect([s().navOpen, s().navSection]).toEqual([true, 'alerts']);
    s().toggleNav('alerts');
    expect(s().navOpen).toBe(false);
    expect(s().navSection).toBe('alerts');
    s().toggleNav('notes');
    expect([s().navOpen, s().navSection]).toEqual([true, 'notes']);
  });

  it('showNav opens the section', () => {
    useUiStore.setState({ navOpen: false });
    useUiStore.getState().showNav('alerts');
    expect(useUiStore.getState()).toMatchObject({ navOpen: true, navSection: 'alerts' });
  });

  it('clamps widths', () => {
    useUiStore.getState().setNavWidth('notes', 50);
    expect(useUiStore.getState().navWidths.notes).toBe(200);
    useUiStore.getState().setNavWidth('notes', 9999);
    expect(useUiStore.getState().navWidths.notes).toBe(480);
    useUiStore.getState().setInspectorWidth(10);
    expect(useUiStore.getState().inspectorWidth).toBe(260);
  });

  it('resizes and resets one section without touching the others', () => {
    useUiStore.getState().setNavWidth('notes', 300);
    useUiStore.getState().setNavWidth('options', 440);
    expect(useUiStore.getState().navWidths).toEqual({ notes: 300, options: 440 });
    useUiStore.getState().resetNavWidth('notes');
    expect(useUiStore.getState().navWidths).toEqual({ options: 440 });
  });

  it('opens and closes the inspector', () => {
    useUiStore.getState().openInspector('drawing', 'd1');
    expect(useUiStore.getState().inspector).toEqual({ view: 'drawing', id: 'd1' });
    useUiStore.getState().closeInspector();
    expect(useUiStore.getState().inspector).toBeNull();
  });

  it('persists the section as watchlist while replayTrading, and omits the inspector', () => {
    useUiStore.setState({ navSection: 'replayTrading', inspector: { view: 'symbol' } });
    const saved = partializeUi(useUiStore.getState()) as Record<string, unknown>;
    expect(saved.navSection).toBe('watchlist');
    expect(saved).not.toHaveProperty('inspector');
    expect(saved).not.toHaveProperty('rightPanel');
  });
});

describe('ui.prefs sync', () => {
  beforeEach(() => {
    useUiStore.setState({ navOpen: true, navSection: 'watchlist', navWidths: {} });
  });

  it('migrates a legacy server payload with rightPanel', () => {
    uiPrefs.write({ rightPanel: null, dockHeight: 300, toolRailHidden: true });
    const s = useUiStore.getState();
    expect(s.navOpen).toBe(false);
    expect(s.toolRailHidden).toBe(true);
    expect(s).not.toHaveProperty('rightPanel');
  });

  it('applies a legacy open panel and rejects unknown sections', () => {
    uiPrefs.write({ rightPanel: 'notes' });
    expect(useUiStore.getState()).toMatchObject({ navOpen: true, navSection: 'notes' });
    uiPrefs.write({ navSection: 'bogus', navOpen: false, navWidths: { notes: 300 } });
    expect(useUiStore.getState()).toMatchObject({
      navOpen: false,
      navSection: 'notes',
      navWidths: { notes: 300 },
    });
  });

  it('applies current-shape payloads and never reads replayTrading', () => {
    uiPrefs.write({
      navOpen: true,
      navSection: 'timeline',
      navWidths: { timeline: 320 },
      inspectorWidth: 280,
    });
    expect(useUiStore.getState()).toMatchObject({
      navSection: 'timeline',
      navWidths: { timeline: 320 },
      inspectorWidth: 280,
    });
    useUiStore.setState({ navSection: 'replayTrading' });
    expect((uiPrefs.read() as { navSection: string }).navSection).toBe('watchlist');
  });

  it('keeps local nav prefs when the payload has no nav keys', () => {
    useUiStore.setState({ navOpen: false, navSection: 'timeline', navWidths: { timeline: 400 } });
    uiPrefs.write({ toolRailHidden: true });
    expect(useUiStore.getState()).toMatchObject({
      navOpen: false,
      navSection: 'timeline',
      navWidths: { timeline: 400 },
      toolRailHidden: true,
    });
  });

  it('legacy payload migrates the section but leaves the local widths', () => {
    useUiStore.setState({ navWidths: { alerts: 400 } });
    uiPrefs.write({ rightPanel: 'alerts', dockHeight: 300 });
    expect(useUiStore.getState()).toMatchObject({
      navOpen: true,
      navSection: 'alerts',
      navWidths: { alerts: 400 },
    });
  });

  it('migrates a server payload with the old shared width', () => {
    uiPrefs.write({ navSection: 'options', navWidth: 360 });
    expect(useUiStore.getState().navWidths).toEqual({ options: 360 });
    expect(useUiStore.getState()).not.toHaveProperty('navWidth');
  });

  it('clamps incoming widths and drops unknown sections', () => {
    uiPrefs.write({ navWidths: { notes: 5000, bogus: 300 }, inspectorWidth: 1 });
    expect(useUiStore.getState().navWidths).toEqual({ notes: 480 });
    expect(useUiStore.getState().inspectorWidth).toBe(260);
  });
});

describe('section sizes', () => {
  it('replaces the saved Hotlists section', () =>
    expect(migrateNavigator({ navSection: 'hotlists' })).toEqual({ navSection: 'watchlist' }));

  it('never saves the workspace size or the docked screen', () => {
    const saved = partializeUi({ ...useUiStore.getState(), navWide: true, screenDocked: true });
    expect(saved).not.toHaveProperty('navWide');
    expect(saved).not.toHaveProperty('screenDocked');
  });

  it('opening a section leaves the open screen', () => {
    useUiStore.setState({ screen: 'screener', navOpen: true, navSection: 'alerts' });
    // The tab of the covered section shows it instead of collapsing it.
    useUiStore.getState().toggleNav('alerts');
    expect(useUiStore.getState()).toMatchObject({ screen: 'charts', navOpen: true });
    useUiStore.getState().toggleNav('alerts');
    expect(useUiStore.getState().navOpen).toBe(false);
  });
});
