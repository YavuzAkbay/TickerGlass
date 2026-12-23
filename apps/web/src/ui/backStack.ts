/**
 * The Back button closes open layers: one history entry per layer (screen, sheet, dialog,
 * popover), so Back closes the topmost one and leaves the app only when nothing is open.
 * Only the number of layers reaches history, so a layer replacing another in the same turn
 * costs no traversal. The URL is never changed.
 */

export interface BackStackEnv {
  history: {
    readonly state: unknown;
    pushState(data: unknown, unused: string): void;
    go(delta: number): void;
  };
  /** Subscribe to `popstate`. */
  onPop: (listener: () => void) => () => void;
  /** Subscribe to events that carry user activation (a click, a key). */
  onGesture: (listener: () => void) => () => void;
  /** Whether layers get history entries now (phones only). Layers are tracked regardless. */
  enabled: () => boolean;
  /** Run after the current task (layers opened and closed together are counted once). */
  defer: (fn: () => void, ms?: number) => void;
}

export interface BackStack {
  /** Register an open layer on top; the returned function removes it (closed by any means). */
  add(close: () => void): () => void;
  /** Make history match the layers, also dropping entries left over from before a reload. */
  sync(): void;
  dispose(): void;
}

/** How long a traversal may take before it counts as lost. */
const LOST_MS = 1000;
const KEY = 'tgDepth';

const depthOf = (state: unknown): number => {
  const depth = (state as { [KEY]?: unknown } | null)?.[KEY];
  return typeof depth === 'number' && depth > 0 ? depth : 0;
};

export function createBackStack(env: BackStackEnv): BackStack {
  const { history, onPop, onGesture, enabled, defer } = env;
  const layers: { close: () => void; closing: boolean }[] = [];
  /** Our entries below and including the current one. */
  let actual = depthOf(history.state);
  /** Depth our own `go()` is heading to, until its popstate arrives. */
  let pending: number | null = null;
  let traversal = 0;
  /**
   * After a user's Back, the depth that was left: those entries still exist ahead, and until
   * the next gesture they are the only way to get entries back. Chrome may skip over entries
   * pushed without one, so a refused close (a confirm, a dirty form) traverses forward.
   */
  let hold: number | null = null;
  let scheduled = false;

  const sync = () => {
    scheduled = false;
    if (pending !== null) return;
    // A close that was refused (a confirm, a dirty form) keeps its layer and gets its entry back.
    for (const layer of layers) layer.closing = false;
    const want = enabled() ? Math.min(layers.length, hold ?? Infinity) : 0;
    if (want === actual) return;
    if (want > actual && hold === null) {
      while (actual < want) {
        actual += 1;
        const state = history.state;
        history.pushState({ ...(typeof state === 'object' ? state : null), [KEY]: actual }, '');
      }
      return;
    }
    pending = want;
    const id = ++traversal;
    history.go(want - actual);
    defer(() => {
      if (pending === null || id !== traversal) return;
      pending = null;
      actual = depthOf(history.state);
      // Nothing ahead after all: stop asking for it.
      if (hold !== null) hold = Math.min(hold, actual);
      schedule();
    }, LOST_MS);
  };

  const schedule = () => {
    if (scheduled) return;
    scheduled = true;
    defer(sync);
  };

  const offGesture = onGesture(() => {
    if (hold === null) return;
    hold = null;
    schedule();
  });

  const offPop = onPop(() => {
    const now = depthOf(history.state);
    const before = pending ?? actual;
    // Entries dropped while disabled are not the user closing anything.
    let lost = enabled() ? before - now : 0;
    if (lost > 0) hold = Math.max(hold ?? 0, before);
    pending = null;
    actual = now;
    // The user went back: close that many layers, topmost first.
    for (let i = layers.length - 1; i >= 0 && lost > 0; i--) {
      const layer = layers[i]!;
      if (layer.closing) continue;
      layer.closing = true;
      lost -= 1;
      layer.close();
    }
    schedule();
  });

  return {
    add(close) {
      const layer = { close, closing: false };
      layers.push(layer);
      schedule();
      return () => {
        const i = layers.indexOf(layer);
        if (i < 0) return;
        layers.splice(i, 1);
        schedule();
      };
    },
    sync: schedule,
    dispose: () => {
      offPop();
      offGesture();
    },
  };
}
