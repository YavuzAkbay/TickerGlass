import type { ReactElement } from 'react';
import { describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  state: {} as Record<string, unknown>,
  alertId: '',
  deps: undefined as unknown[] | undefined,
  run: vi.fn(),
  execute: vi.fn(),
}));

// The components are called as functions; an effect runs when its deps changed.
vi.mock('react', async (orig) => ({
  ...(await orig<typeof import('react')>()),
  useState: () => [h.alertId, () => {}],
  useMemo: (fn: () => unknown) => fn(),
  useRef: () => ({ current: {} }),
  useEffect: (fn: () => unknown, deps: unknown[]) => {
    // The observer effect is the one keyed on `hasMore` (a boolean).
    if (typeof deps[0] !== 'boolean') return;
    if (h.deps?.every((d, i) => d === deps[i])) return;
    h.deps = deps;
    h.run();
    fn();
  },
}));
vi.mock('../store', () => ({ useAlerts: (sel: (s: unknown) => unknown) => sel(h.state) }));
vi.mock('../sync', () => ({}));
vi.mock('../../commands/registry', () => ({ commands: { execute: h.execute } }));

import { AlertLog } from './AlertLog';
import { AlertRow } from './AlertRow';

const entry = (id: number) => ({ id, alertId: 'other', read: true });
const state = (ids: number[]) => ({
  log: ids.map(entry),
  alerts: {},
  logHasMore: true,
  unread: 0,
  focusEntry: null,
});

describe('AlertLog paging with a filter', () => {
  it('watches again after a page without matches, but not after an empty one', () => {
    vi.stubGlobal(
      'IntersectionObserver',
      class {
        observe() {}
        disconnect() {}
      },
    );
    h.alertId = 'mine';
    h.state = state([3]);
    AlertLog();
    h.state = state([3, 2]);
    AlertLog();
    expect(h.run).toHaveBeenCalledTimes(2);
    h.state = state([3, 2]);
    AlertLog();
    expect(h.run).toHaveBeenCalledTimes(2);
  });
});

describe('AlertRow keyboard', () => {
  it('switches the chart on Enter on the row, not on its menu button', () => {
    h.state = { pulse: null };
    const row = AlertRow({
      alert: {
        id: 'a',
        symbol: 'AAPL',
        interval: '1D',
        status: 'active',
        spec: {
          trigger: 'once',
          left: { kind: 'price', field: 'close' },
          condition: { op: 'crossingUp', right: { kind: 'value', value: 1 } },
        },
      } as never,
    }) as ReactElement<{ onKeyDown: (e: unknown) => void }>;
    const self = {};
    row.props.onKeyDown({ key: 'Enter', target: {}, currentTarget: self });
    expect(h.execute).not.toHaveBeenCalled();
    row.props.onKeyDown({ key: 'Enter', target: self, currentTarget: self });
    expect(h.execute).toHaveBeenCalledWith('chart.setSymbol', 'AAPL');
  });
});
