import {
  ERASER_TOOL,
  MEASURE_TOOL,
  PICK_TOOL,
  ZOOM_TOOL,
  getDrawingTool,
  type Drawing,
  type DrawingStyle,
} from '@tickerglass/engine';
import { useLayoutGrid } from '../layout/store';
import { POSITION_TYPES } from '../sizing/commands';
import { positionStyleFromPrefs, useSizingPrefs } from '../sizing/prefs';
import { addIndicator } from '../indicators/actions';
import type { ChartSession } from '../chart/session';
import { runInSession, scopedOn } from '../store/chart';
import { useUiStore } from '../store/ui';
import { toHideMode } from '../toolbar/commands';
import {
  ANCHORED_VWAP_ID,
  findSticker,
  isCursorTool,
  isToolAvailable,
  resetToCursor,
} from '../toolbar/tools';
import { REPLAY_PICK_ID, SCISSORS_CURSOR } from '../replay/tool';
import { openContextMenu } from '../ui/ContextMenu';
import { toast } from '../ui/Toast';
import {
  amendGesture,
  foldHistorySince,
  historyMark,
  inLabelledGesture,
  recordGesture,
  removePaneDrawings,
  type Change,
} from './actions';
import { drawingMenuItems, openDrawingSettings, openTextEditor } from './menu';
import { toolName } from './model';
import { keepPerDrawingStyle } from './per-drawing';

export { keepPerDrawingStyle };
import {
  drawingsFor,
  startDrawingPersistence,
  useDrawingStore,
  useDrawingTemplates,
} from './store';
import { reconcileDrawings, replaceDrawings, type SyncedDrawings } from './sync';

/**
 * With drawing sync off a new drawing belongs to the chart it was made on
 * (also a paste of another chart's drawing); with it on, to no chart.
 */
export function bindToChart(d: Drawing, chartId: string): Drawing {
  const want = useLayoutGrid.getState().sync.drawings ? undefined : chartId;
  if (d.chartId === want) return d;
  const { chartId: _old, ...rest } = d;
  return want === undefined ? rest : { ...rest, chartId: want };
}

type UiSnapshot = ReturnType<typeof useUiStore.getState>;

/** Left-toolbar hide button in "Hide drawings" / "Hide all" mode. */
const drawingsHidden = (s: UiSnapshot) =>
  s.hideAll && ['drawings', 'all'].includes(toHideMode(s.groupTools.hide));

/** Engine tool for a left-toolbar tool id and the preset style it is armed with. */
export interface EngineTool {
  type: string;
  style?: DrawingStyle;
  /** CSS cursor and cut preview (the replay scissors). */
  cursor?: string;
  cutPreview?: boolean;
}

/**
 * Engine tool for a left-toolbar tool id: a registered type, an engine mode
 * ('eraser', 'measure', 'zoom-in'; Anchored VWAP arms the pick-point mode), the
 * engine `icon` tool preset with the glyph for emoji-*, sticker-* and icon-* ids,
 * or null (cursors).
 */
export function engineTool(id: string): EngineTool | null {
  if (getDrawingTool(id)) return { type: id };
  if (id === ERASER_TOOL || id === MEASURE_TOOL || id === ZOOM_TOOL) return { type: id };
  if (id === REPLAY_PICK_ID) return { type: PICK_TOOL, cursor: SCISSORS_CURSOR, cutPreview: true };
  if (id === ANCHORED_VWAP_ID) return isToolAvailable(id) ? { type: PICK_TOOL } : null;
  const sticker = findSticker(id);
  if (sticker && getDrawingTool('icon')) return { type: 'icon', style: { glyph: sticker.glyph } };
  return null;
}

let sharedPersistence: ReturnType<typeof startDrawingPersistence> | null = null;
let persistenceUsers = 0;

/**
 * The drawing store is global, so one writer serves every chart: a writer per chart would save
 * N times, merge each other tab save N times and toast a failing storage N times. Started by
 * the first attached chart, stopped (and flushed) when the last one detaches.
 */
export function acquireDrawingPersistence(): { flush: () => void; release: () => void } {
  sharedPersistence ??= startDrawingPersistence(undefined, 300, (m) => toast(m, 'error'));
  persistenceUsers++;
  const shared = sharedPersistence;
  let released = false;
  return {
    flush: shared.flush,
    release: () => {
      if (released) return;
      released = true;
      if (--persistenceUsers > 0) return;
      shared.stop();
      sharedPersistence = null;
    },
  };
}

/**
 * Keep `chart`'s drawings in sync with the drawing store and the left
 * toolbar, turn engine events into undo steps, and persist the store.
 * Attach before the indicators so a pane removal folds both into one step.
 */
export function attachDrawings(
  session: Pick<ChartSession, 'id' | 'chart' | 'view' | 'history' | 'drawingRuntime'>,
  host: HTMLElement,
): () => void {
  const { chart, drawingRuntime: runtime } = session;
  const on = scopedOn(session);
  const persistence = acquireDrawingPersistence();
  const symbol = () => session.view.getState().symbol;
  let shownSymbol: string | null = null;
  let dirty = false;
  const synced: SyncedDrawings = new Map();
  // Engine calls below can emit events that change the store (setDrawings
  // aborting an eraser gesture reports its removals), re-entering sync with
  // `wanted` already stale. Nested calls only flag a rerun.
  let syncing = false;
  let again = false;

  const syncOnce = () => {
    const sym = symbol();
    const wanted = drawingsFor(useDrawingStore.getState(), sym, session.id);
    if (sym !== shownSymbol) {
      shownSymbol = sym;
      replaceDrawings(chart, wanted, synced);
      return;
    }
    try {
      reconcileDrawings(chart, wanted, synced);
    } catch (err) {
      // An inconsistent engine list: replace it wholesale.
      console.error(err);
      replaceDrawings(chart, wanted, synced);
    }
  };

  const sync = () => {
    if (runtime.getState().dragging) {
      dirty = true;
      return;
    }
    if (syncing) {
      again = true;
      return;
    }
    dirty = false;
    syncing = true;
    try {
      do {
        again = false;
        syncOnce();
      } while (again);
    } finally {
      syncing = false;
    }
  };

  // Tool + preset glyph last armed: stickers share the engine `icon` type.
  let armed: string | null = null;
  const syncTool = () => {
    const ui = useUiStore.getState();
    const want = engineTool(ui.activeTool);
    const key = want
      ? `${want.type}:${String(want.style?.glyph ?? '')}:${want.cursor ? 'cut' : ''}`
      : null;
    if (chart.getActiveTool() === (want?.type ?? null) && key === armed) return;
    try {
      const opts = {
        ...(want?.style ? { style: want.style } : {}),
        ...(want?.cursor ? { cursor: want.cursor } : {}),
        ...(want?.cutPreview ? { cutPreview: true } : {}),
      };
      chart.setActiveTool(want?.type ?? null, Object.keys(opts).length ? opts : undefined);
      armed = key;
    } catch {
      toast('This tool is not available yet');
      resetToCursor();
    }
  };

  const syncOptions = () => {
    const ui = useUiStore.getState();
    const next = {
      stayInDrawingMode: ui.stayInDrawingMode,
      lockAll: ui.lockAll,
      hideAll: drawingsHidden(ui),
    };
    const cur = chart.getDrawingOptions();
    if (
      cur.stayInDrawingMode !== next.stayInDrawingMode ||
      cur.lockAll !== next.lockAll ||
      cur.hideAll !== next.hideAll
    )
      chart.setDrawingOptions(next);
  };

  sync();
  syncTool();
  syncOptions();

  const onPointerUp = (e: PointerEvent) => {
    if (host.contains(e.target as Node))
      runtime.setState({ pointer: { x: e.clientX, y: e.clientY } });
  };
  const onPageHide = () => persistence.flush();
  window.addEventListener('pointerup', onPointerUp, true);
  window.addEventListener('pagehide', onPageHide);
  window.addEventListener('beforeunload', onPageHide);

  // Ids whose drag just ended: drawingCreated for them is an Alt+drag clone.
  let dragEnded: Set<string> | null = null;

  const offs = [
    useDrawingStore.subscribe(sync),
    session.view.subscribe((s, prev) => {
      if (s.symbol !== prev.symbol) sync();
    }),
    useUiStore.subscribe(() => {
      syncTool();
      syncOptions();
    }),

    on('drawingCreated', ({ drawing }) => {
      const name = toolName(drawing.type);
      const clone = !!dragEnded?.has(drawing.id);
      const label = !clone
        ? `Create ${name}`
        : dragEnded!.size === 1
          ? `Clone ${name}`
          : 'Clone drawings';
      // "Sync new drawings": drawings made with a tool start synced to all symbols
      // (clones and pastes keep the scope of their source). The store records
      // the create with its final scope; the store -> engine sync then updates
      // the engine copy, so persistence (which follows the store) never sees
      // a symbol-scoped intermediate.
      const synced =
        !clone &&
        !inLabelledGesture() &&
        drawing.scope === 'symbol' &&
        useUiStore.getState().syncNewDrawings
          ? { ...drawing, scope: 'all' as const }
          : drawing;
      const after = bindToChart(synced, session.id);
      recordGesture(label, [{ before: null, after }]);
    }),
    on('drawingChanged', ({ changes }) =>
      recordGesture(
        changes.length === 1 ? `Move ${toolName(changes[0]!.after.type)}` : 'Move drawings',
        changes as Change[],
      ),
    ),
    on('drawingsRemoved', ({ drawings }) =>
      recordGesture(
        drawings.length === 1 ? `Remove ${toolName(drawings[0]!.type)}` : 'Remove drawings',
        drawings.map((d) => ({ before: d, after: null })),
      ),
    ),
    on('selectionChanged', ({ ids }) => {
      const textEdit = runtime.getState().textEdit;
      runtime.setState({
        selection: ids,
        ...(textEdit && !ids.includes(textEdit.id) ? { textEdit: null } : {}),
      });
    }),
    on('drawingDrag', ({ ids, phase }) => {
      runtime.setState({ dragging: phase === 'start' });
      if (phase === 'end') {
        dragEnded = new Set(ids);
        queueMicrotask(() => (dragEnded = null));
        if (dirty) sync();
      }
    }),
    on('drawingContextMenu', (e) =>
      openContextMenu(e.clientX, e.clientY, drawingMenuItems(chart.getSelection())),
    ),
    on('drawingDoubleClick', (e) => {
      const d = chart.getDrawing(e.id);
      const def = d && getDrawingTool(d.type);
      if (def?.text && (e.part.kind === 'text' || def.group === 'annotation'))
        openTextEditor(e.id, e.clientX, e.clientY, false);
      else openDrawingSettings(e.id);
    }),
    on('toolFinished', ({ type, drawingId, active }) => {
      if (drawingId) {
        // The user's saved default style applies to drawings made with the tool.
        const saved = useDrawingTemplates.getState().defaults[type];
        // New position drawings also take the saved position-size inputs.
        const sizing = POSITION_TYPES.includes(type)
          ? positionStyleFromPrefs(useSizingPrefs.getState())
          : {};
        const style = saved || Object.keys(sizing).length ? { ...saved, ...sizing } : undefined;
        const def = getDrawingTool(type);
        const d = chart.getDrawing(drawingId);
        // A saved icon default must not replace the sticker that was just placed,
        // nor a saved path-sketch default the random seed of this drawing.
        if (style) amendGesture(drawingId, { style: keepPerDrawingStyle(type, style, d?.style) });
        const at = runtime.getState().pointer;
        if (def?.text && def.group === 'annotation' && d && !d.text && at)
          openTextEditor(drawingId, at.x, at.y, true);
      }
      if (!active && !isCursorTool(useUiStore.getState().activeTool)) resetToCursor();
    }),
    on('pointPicked', ({ time }) => {
      // Anchored VWAP entry: the clicked bar is the anchor.
      if (useUiStore.getState().activeTool === ANCHORED_VWAP_ID)
        addIndicator(ANCHORED_VWAP_ID, { inputs: { anchor: time } });
    }),
    on('paneRemoved', ({ paneId }) => {
      // An undo/redo removed the pane: its entry restores everything itself.
      if (session.history.getState().applying) return;
      // The indicator controller pushes its own step for the pane's studies
      // in this same dispatch; fold it and the drawings into one step.
      const mark = historyMark();
      queueMicrotask(() =>
        runInSession(session.id, () => {
          removePaneDrawings(paneId);
          foldHistorySince(mark, 'Remove pane');
        }),
      );
    }),
  ];

  return () => {
    offs.forEach((off) => off());
    window.removeEventListener('pointerup', onPointerUp, true);
    window.removeEventListener('pagehide', onPageHide);
    window.removeEventListener('beforeunload', onPageHide);
    persistence.release();
    runtime.setState({ selection: [], dragging: false, textEdit: null });
  };
}
