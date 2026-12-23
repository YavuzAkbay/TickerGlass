import { describe, expect, it } from 'vitest';
import { createBackStack } from './backStack';

/** A browser history: pushes truncate forward entries, traversals pop asynchronously. */
function harness(initial: unknown = null) {
  const entries: unknown[] = [initial];
  let index = 0;
  let listener = () => {};
  let gesture = () => {};
  const phone = { on: true };
  let pushes = 0;
  const tasks: (() => void)[] = [];
  const timers: (() => void)[] = [];
  const pops: number[] = [];
  const history = {
    get state() {
      return entries[index];
    },
    pushState(data: unknown) {
      pushes++;
      entries.splice(++index, Infinity, data);
    },
    go(delta: number) {
      pops.push(delta);
    },
  };
  const env = {
    history,
    onPop: (l: () => void) => {
      listener = l;
      return () => {};
    },
    onGesture: (l: () => void) => {
      gesture = l;
      return () => {};
    },
    enabled: () => phone.on,
    defer: (fn: () => void, ms?: number) => void (ms ? timers : tasks).push(fn),
  };
  const move = (delta: number) => {
    index = Math.max(0, Math.min(entries.length - 1, index + delta));
    listener();
  };
  /** Run deferred tasks and deliver traversals until quiet. */
  const settle = () => {
    for (let n = 0; n < 20 && (tasks.length || pops.length); n++) {
      tasks.splice(0).forEach((t) => t());
      const delta = pops.shift();
      if (delta !== undefined) move(delta);
    }
  };
  return {
    env,
    settle,
    tasks,
    timers,
    pops,
    back: (n = 1) => {
      move(-n);
      settle();
    },
    forward: () => {
      move(1);
      settle();
    },
    phone,
    tap: () => {
      gesture();
      settle();
    },
    get pushes() {
      return pushes;
    },
    get depth() {
      return index;
    },
  };
}

function setup(initial?: unknown) {
  const h = harness(initial);
  const stack = createBackStack(h.env);
  const closed: string[] = [];
  const open = (name: string) => {
    const remove = stack.add(() => {
      closed.push(name);
      remove();
    });
    return remove;
  };
  return { ...h, h, stack, closed, open };
}

describe('back stack', () => {
  it('keeps one entry per layer and Back closes the topmost only', () => {
    const { h, open, closed, settle, back } = setup();
    open('screen');
    open('sheet');
    open('menu');
    settle();
    expect(h.depth).toBe(3);
    back();
    expect(closed).toEqual(['menu']);
    back();
    back();
    expect(closed).toEqual(['menu', 'sheet', 'screen']);
    expect(h.depth).toBe(0);
  });

  it('drops the entry of a layer closed by other means without closing another', () => {
    const { h, open, closed, settle } = setup();
    open('sheet');
    const remove = open('dialog');
    settle();
    remove();
    settle();
    expect(h.depth).toBe(1);
    expect(closed).toEqual([]);
  });

  it('does not traverse when one layer replaces another', () => {
    const { h, open, settle, pops, closed, back } = setup();
    const menu = open('menu');
    settle();
    menu();
    open('dialog');
    h.tasks.splice(0).forEach((t) => t());
    expect(pops).toEqual([]);
    back();
    expect(closed).toEqual(['dialog']);
  });

  it('stays consistent when layers change while a traversal is in flight', () => {
    const { h, open, settle, closed, back } = setup();
    const a = open('a');
    settle();
    a();
    h.tasks.splice(0).forEach((t) => t());
    open('b');
    settle();
    expect(h.depth).toBe(1);
    expect(closed).toEqual([]);
    back();
    expect(closed).toEqual(['b']);
  });

  it('closes two layers for two quick presses, even before the first is removed', () => {
    const { h, stack, settle } = setup();
    const closed: string[] = [];
    stack.add(() => closed.push('a'));
    stack.add(() => closed.push('b'));
    settle();
    h.tasks.length = 0;
    h.env.history.go(0);
    h.pops.length = 0;
    h.back(2);
    expect(closed).toEqual(['b', 'a']);
  });

  it('puts the entry back when the close is refused', () => {
    const { h, stack, settle, back } = setup();
    let asked = 0;
    stack.add(() => asked++);
    settle();
    back();
    expect([asked, h.depth]).toEqual([1, 1]);
    back();
    expect([asked, h.depth]).toEqual([2, 1]);
  });

  it('restores a refused entry by traversal and covers the confirm with it', () => {
    const { h, stack, settle, back } = setup();
    const events: string[] = [];
    let confirm: (() => void) | null = null;
    const remove = stack.add(() => {
      events.push('asked');
      confirm = stack.add(() => {
        events.push('kept');
        confirm!();
      });
    });
    settle();
    const pushed = h.pushes;
    back();
    back(); // Back on the confirm: keep editing.
    back();
    expect(events).toEqual(['asked', 'kept', 'asked']);
    expect([h.depth, h.pushes]).toEqual([1, pushed]);
    // Discard: a button, which closes both.
    confirm!();
    remove();
    h.tap();
    expect(h.depth).toBe(0);
  });

  it('pushes the entry a confirm is owed once there is a gesture', () => {
    const { h, stack, settle, back } = setup();
    stack.add(() => stack.add(() => {}));
    settle();
    back();
    expect(h.depth).toBe(1);
    h.tap();
    expect(h.depth).toBe(2);
  });

  it('keeps the open order across widths and adds entries only on phones', () => {
    const { h, stack, open, closed, settle, back } = setup();
    h.phone.on = false;
    open('dialog');
    open('menu');
    settle();
    expect(h.depth).toBe(0);
    h.phone.on = true;
    stack.sync();
    settle();
    expect(h.depth).toBe(2);
    h.phone.on = false;
    stack.sync();
    settle();
    expect([h.depth, closed]).toEqual([0, []]);
    h.phone.on = true;
    stack.sync();
    settle();
    back();
    expect(closed).toEqual(['menu']);
  });

  it('drops entries left over from before a reload', () => {
    const h = harness();
    h.env.history.pushState({ tgDepth: 1 });
    h.env.history.pushState({ tgDepth: 2 });
    createBackStack(h.env).sync();
    h.settle();
    expect(h.depth).toBe(0);
  });

  it('steps back off a forward entry', () => {
    const { h, open, settle, back, forward } = setup();
    open('sheet');
    settle();
    back();
    forward();
    expect(h.depth).toBe(0);
  });

  it('keeps other history state', () => {
    const { h, open, settle } = setup({ keep: 1 });
    open('sheet');
    settle();
    expect(h.env.history.state).toEqual({ keep: 1, tgDepth: 1 });
  });

  it('recovers when a traversal never reports back', () => {
    const { h, open, settle } = setup();
    const a = open('a');
    settle();
    a();
    h.tasks.splice(0).forEach((t) => t());
    h.pops.length = 0;
    h.timers.splice(0).forEach((t) => t());
    settle();
    expect(h.depth).toBe(0);
  });
});
