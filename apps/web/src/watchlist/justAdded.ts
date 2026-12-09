import { useSyncExternalStore } from 'react';

/**
 * Symbols added to a list a moment ago, keyed `listId:SYMBOL`. Rows read it to play their
 * one-shot entrance; entries expire on their own, so a row the virtualizer remounts later
 * does not replay it, and the list's own order/throttling never matters.
 */
const LIFETIME_MS = 700;
const live = new Map<string, ReturnType<typeof setTimeout>>();
const listeners = new Set<() => void>();
let snapshot: ReadonlySet<string> = new Set();

const publish = () => {
  snapshot = new Set(live.keys());
  for (const fn of [...listeners]) fn();
};

export const justAddedKey = (listId: string, symbol: string): string => `${listId}:${symbol}`;

export function markJustAdded(listId: string, symbols: readonly string[]): void {
  if (!symbols.length) return;
  for (const symbol of symbols) {
    const key = justAddedKey(listId, symbol);
    clearTimeout(live.get(key));
    live.set(
      key,
      setTimeout(() => {
        live.delete(key);
        publish();
      }, LIFETIME_MS),
    );
  }
  publish();
}

const subscribe = (fn: () => void) => {
  listeners.add(fn);
  return () => void listeners.delete(fn);
};

/** The live set (stable identity until it changes). */
export const useJustAdded = (): ReadonlySet<string> =>
  useSyncExternalStore(subscribe, () => snapshot);
