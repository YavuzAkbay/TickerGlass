/** Does a typed ticker exist? Asks `/symbols/{symbol}` once the typing pauses. */
import { useEffect, useState } from 'react';
import { ApiError, cachedJson } from '../api/client';
import type { SymbolMeta } from '../api/types';

export type SymbolCheck =
  | { state: 'idle' }
  | { state: 'checking' }
  | { state: 'ok'; meta: SymbolMeta }
  /** The provider has no such symbol. */
  | { state: 'unknown' }
  /** The check itself failed (offline, rate limit): do not block on it. */
  | { state: 'unverified' };

const DELAY = 400;
const TTL = 10 * 60_000;

export function useSymbolCheck(symbol: string | null): SymbolCheck {
  const sym = symbol?.trim().toUpperCase() ?? '';
  const [res, setRes] = useState<{ sym: string; check: SymbolCheck } | null>(null);
  useEffect(() => {
    if (!sym) return;
    let alive = true;
    const id = setTimeout(() => {
      cachedJson<SymbolMeta>(`/symbols/${encodeURIComponent(sym)}`, TTL).then(
        (meta) => alive && setRes({ sym, check: { state: 'ok', meta } }),
        (e: unknown) =>
          alive &&
          setRes({
            sym,
            check: {
              state:
                e instanceof ApiError && (e.status === 404 || e.status === 422)
                  ? 'unknown'
                  : 'unverified',
            },
          }),
      );
    }, DELAY);
    return () => {
      alive = false;
      clearTimeout(id);
    };
  }, [sym]);
  if (!sym) return { state: 'idle' };
  return res?.sym === sym ? res.check : { state: 'checking' };
}
