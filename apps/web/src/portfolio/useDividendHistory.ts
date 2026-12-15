/** Dividend history (`/events/{symbol}`) of the held symbols, fetched only while `enabled`. */
import type { DividendPoint } from '@tickerglass/portfolio';
import { useEffect, useMemo, useRef, useState } from 'react';
import { fetchEvents } from '../events/api';

export interface DividendHistory {
  /** Ex-dividend dates by symbol; null when that symbol's request failed. Absent until answered. */
  events: Record<string, DividendPoint[] | null>;
  /** Some requested symbol has not been answered yet. */
  pending: boolean;
}

export const RETRY_MS = 60_000;
export const MAX_ATTEMPTS = 3;

/**
 * Never blocks: a symbol is absent from `events` until its answer arrives. Each symbol is asked
 * once per attempt, and one round lands in a single state update. A failed symbol (null) is asked
 * again after `RETRY_MS`, up to `MAX_ATTEMPTS` times in all. The shared request cache takes no
 * abort signal, so an answer arriving after unmount is simply dropped.
 */
export function useDividendHistory(symbols: readonly string[], enabled: boolean): DividendHistory {
  const key = symbols.join('|');
  const list = useMemo(() => (key ? key.split('|') : []), [key]);
  const [events, setEvents] = useState<Record<string, DividendPoint[] | null>>({});
  const [round, setRound] = useState(0);
  const asked = useRef(new Set<string>());
  const attempts = useRef(new Map<string, number>());
  const timers = useRef(new Set<number>());
  // A ref toggled by an effect (not a local flag) so a remount (StrictMode) keeps delivering.
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    const pending = timers.current;
    return () => {
      alive.current = false;
      pending.forEach((id) => window.clearTimeout(id));
      pending.clear();
    };
  }, []);

  useEffect(() => {
    if (!enabled) return;
    const todo = list.filter((s) => !asked.current.has(s));
    if (!todo.length) return;
    todo.forEach((s) => {
      asked.current.add(s);
      attempts.current.set(s, (attempts.current.get(s) ?? 0) + 1);
    });
    void Promise.allSettled(todo.map((s) => fetchEvents(s))).then((res) => {
      if (!alive.current) return;
      const add: Record<string, DividendPoint[] | null> = {};
      const retry: string[] = [];
      res.forEach((r, i) => {
        const s = todo[i];
        if (!s) return;
        if (r.status === 'fulfilled') {
          add[s] = (r.value.dividends ?? []).map((d) => ({ t: d.t, amount: d.amount }));
        } else {
          add[s] = null;
          if ((attempts.current.get(s) ?? 0) < MAX_ATTEMPTS) retry.push(s);
        }
      });
      setEvents((p) => ({ ...p, ...add }));
      if (retry.length) {
        const id = window.setTimeout(() => {
          timers.current.delete(id);
          retry.forEach((s) => asked.current.delete(s));
          setRound((n) => n + 1);
        }, RETRY_MS);
        timers.current.add(id);
      }
    });
  }, [list, enabled, round]);

  const pending = enabled && list.some((s) => !(s in events));
  return { events, pending };
}
