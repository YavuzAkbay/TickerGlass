/** Sector, industry and asset class of the held symbols: screener snapshot first, then the API. */
import { useEffect, useMemo, useRef, useState } from 'react';
import { cachedJson } from '../api/client';
import type { Fundamentals, SymbolMeta } from '../api/types';
import { peekSnapshot, snapshotsDisabled, useSnapshots } from '../screener/server/snapshot';
import type { AssetClass, Classification, Classify } from './allocation';

const TTL = 30 * 60_000;
const CLS_KEY: Record<string, AssetClass> = {
  stocks: 'stock',
  etfs: 'etf',
  commodities: 'commodity',
  crypto: 'crypto',
};

/** Provider quote type to an asset class key; an unknown type is `other`, null when empty. */
export function assetClassKey(type: string | null | undefined): AssetClass | null {
  const t = type?.trim().toUpperCase();
  if (!t) return null;
  switch (t) {
    case 'EQUITY':
    case 'STOCK':
      return 'stock';
    case 'ETF':
      return 'etf';
    case 'MUTUALFUND':
    case 'FUND':
      return 'fund';
    case 'CRYPTOCURRENCY':
    case 'CRYPTO':
      return 'crypto';
    case 'CURRENCY':
      return 'currency';
    case 'FUTURE':
      return 'futures';
    case 'INDEX':
      return 'index';
    default:
      return 'other';
  }
}

const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : null);

export interface Needs {
  sector?: boolean;
  industry?: boolean;
  /** Asset class and listing country (both read the provider type). */
  type?: boolean;
}

/**
 * `classify` for `symbols`. Never blocks: a symbol stays unclassified until its answers arrive.
 * Only the requested facts are fetched: `/symbols/{s}` for `type`, and `/fundamentals/{s}` for
 * sector/industry once the snapshot has answered and lacks the symbol (always for industry, which
 * the snapshot does not carry). Results of one round land in a single state update.
 */
export function useClassification(symbols: readonly string[], needs: Needs = {}): Classify {
  const { sector = false, industry = false, type = false } = needs;
  const key = symbols.join('|');
  const list = useMemo(() => (key ? key.split('|') : []), [key]);
  const snaps = useSnapshots(list, { enabled: sector || industry });
  const [meta, setMeta] = useState<Record<string, Classification>>({});
  const [fund, setFund] = useState<Record<string, Classification>>({});
  // What was already asked for (answered or failed), so nothing is requested twice.
  const askedMeta = useRef(new Set<string>());
  const askedFund = useRef(new Set<string>());

  useEffect(() => {
    if (!type) return;
    const todo = list.filter((s) => !askedMeta.current.has(s));
    if (!todo.length) return;
    todo.forEach((s) => askedMeta.current.add(s));
    void Promise.allSettled(
      todo.map((s) => cachedJson<SymbolMeta>(`/symbols/${encodeURIComponent(s)}`, TTL)),
    ).then((res) => {
      const add: Record<string, Classification> = {};
      res.forEach((r, i) => {
        const s = todo[i];
        if (s && r.status === 'fulfilled')
          add[s] = {
            name: str(r.value.name),
            type: r.value.type,
            assetClass: assetClassKey(r.value.type),
          };
      });
      setMeta((p) => ({ ...p, ...add }));
    });
  }, [list, type]);

  // A symbol needs fundamentals once the snapshot answered for it (or is off) and has no sector.
  const wantFund = list.filter((s) => {
    if (!sector && !industry) return false;
    const settled = snapshotsDisabled() || peekSnapshot(s) !== undefined;
    if (!settled) return false;
    const row = snaps[s.toUpperCase()];
    return industry || !str(row?.['sector']);
  });
  const wantKey = wantFund.join('|');
  useEffect(() => {
    const todo = (wantKey ? wantKey.split('|') : []).filter((s) => !askedFund.current.has(s));
    if (!todo.length) return;
    todo.forEach((s) => askedFund.current.add(s));
    void Promise.allSettled(
      todo.map((s) => cachedJson<Fundamentals>(`/fundamentals/${encodeURIComponent(s)}`, TTL)),
    ).then((res) => {
      const add: Record<string, Classification> = {};
      res.forEach((r, i) => {
        const s = todo[i];
        if (s && r.status === 'fulfilled')
          add[s] = { sector: str(r.value.info.sector), industry: str(r.value.info.industry) };
      });
      setFund((p) => ({ ...p, ...add }));
    });
  }, [wantKey]);

  return useMemo(
    () => (symbol) => {
      const snap = snaps[symbol.toUpperCase()];
      const m = meta[symbol];
      const f = fund[symbol];
      return {
        name: str(snap?.['name']) ?? m?.name ?? null,
        sector: str(snap?.['sector']) ?? f?.sector ?? null,
        industry: str(snap?.['industry']) ?? f?.industry ?? null,
        assetClass: m?.assetClass ?? CLS_KEY[str(snap?.['cls']) ?? ''] ?? null,
        type: m?.type ?? null,
      };
    },
    [snaps, meta, fund],
  );
}
