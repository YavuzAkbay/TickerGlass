/** Strategy builder state: one draft per symbol, saved strategies and the risk-free rate (local only). */
import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import { isObj } from '../../persist/net';
import { DEFAULT_MULTIPLIER, DEFAULT_RATE, type Leg, type LegKind, type Strategy } from './types';

export const MAX_SAVED = 50;
export const MAX_LEGS = 40;
const MAX_NAME = 80;
const KINDS: readonly LegKind[] = ['call', 'put', 'stock'];

const fin = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const key = (symbol: string): string => symbol.toUpperCase();
const newId = (): string => crypto.randomUUID();

/** A stored leg, or null when it is not usable. */
export function parseLeg(v: unknown): Leg | null {
  if (!isObj(v)) return null;
  const kind = KINDS.find((k) => k === v.kind);
  if (!kind || typeof v.id !== 'string' || v.id === '') return null;
  if (!fin(v.qty) || v.qty === 0 || !fin(v.premium) || v.premium < 0) return null;
  const leg: Leg = { id: v.id, kind, qty: v.qty, premium: v.premium };
  if (kind !== 'stock') {
    if (!fin(v.strike) || v.strike <= 0) return null;
    if (typeof v.expiry !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v.expiry)) return null;
    leg.strike = v.strike;
    leg.expiry = v.expiry;
    if (fin(v.iv) && v.iv > 0) leg.iv = v.iv;
  }
  return leg;
}

/** Valid legs only, at most `MAX_LEGS`, with unique ids. */
export function cleanLegs(list: readonly unknown[]): Leg[] {
  const seen = new Set<string>();
  const out: Leg[] = [];
  for (const raw of list) {
    const leg = parseLeg(raw);
    if (!leg || seen.has(leg.id)) continue;
    seen.add(leg.id);
    out.push(leg);
    if (out.length >= MAX_LEGS) break;
  }
  return out;
}

/** A stored strategy, or null when it is not usable. */
export function parseStrategy(v: unknown): Strategy | null {
  if (!isObj(v) || typeof v.id !== 'string' || v.id === '') return null;
  if (typeof v.symbol !== 'string' || v.symbol === '' || typeof v.name !== 'string') return null;
  if (!Array.isArray(v.legs)) return null;
  const legs = cleanLegs(v.legs);
  return {
    id: v.id,
    name: v.name.slice(0, MAX_NAME),
    symbol: v.symbol,
    legs,
    multiplier: fin(v.multiplier) && v.multiplier > 0 ? v.multiplier : DEFAULT_MULTIPLIER,
    createdAt: fin(v.createdAt) ? v.createdAt : 0,
    updatedAt: fin(v.updatedAt) ? v.updatedAt : 0,
  };
}

interface Persisted {
  drafts: Record<string, Strategy>;
  saved: Strategy[];
  rate: number;
}

export function parseStored(v: unknown): Partial<Persisted> {
  const out: Partial<Persisted> = {};
  if (!isObj(v)) return out;
  if (isObj(v.drafts)) {
    const drafts: Record<string, Strategy> = {};
    for (const [k, d] of Object.entries(v.drafts)) {
      const s = parseStrategy(d);
      if (s) drafts[k.toUpperCase()] = s;
    }
    out.drafts = drafts;
  }
  if (Array.isArray(v.saved))
    out.saved = v.saved
      .map(parseStrategy)
      .filter((s): s is Strategy => s !== null)
      .slice(-MAX_SAVED);
  if (fin(v.rate) && v.rate >= -0.05 && v.rate <= 1) out.rate = v.rate;
  return out;
}

/** Fields to change on a leg; `undefined` clears an optional field. */
export type LegPatch = { [K in keyof Omit<Leg, 'id'>]?: Leg[K] | undefined };

interface StrategyState extends Persisted {
  /** Append a leg to the symbol's draft (created on first use); null when invalid or at the leg cap. */
  addLeg: (symbol: string, leg: Omit<Leg, 'id'>) => Leg | null;
  /** Ignored when the result would be an invalid leg. */
  updateLeg: (symbol: string, id: string, patch: LegPatch) => void;
  removeLeg: (symbol: string, id: string) => void;
  /** Replace all legs (templates, refreshed prices). */
  setLegs: (symbol: string, legs: Leg[]) => void;
  setMultiplier: (symbol: string, multiplier: number) => void;
  setRate: (rate: number) => void;
  /** Save a copy of the draft under `name`; the oldest is dropped past the cap (`dropped`). */
  save: (symbol: string, name: string) => { strategy: Strategy; dropped: boolean } | null;
  /** Make a saved strategy the draft of its symbol; returns it. */
  load: (id: string) => Strategy | null;
  rename: (id: string, name: string) => void;
  deleteSaved: (id: string) => void;
  /** Empty the symbol's draft. */
  clear: (symbol: string) => void;
}

const blank = (symbol: string, now: number): Strategy => ({
  id: newId(),
  name: '',
  symbol: symbol.toUpperCase(),
  legs: [],
  multiplier: DEFAULT_MULTIPLIER,
  createdAt: now,
  updatedAt: now,
});

export const useStrategies = create<StrategyState>()(
  persist<StrategyState, [], [], Persisted>(
    (set, get) => {
      const edit = (symbol: string, fn: (d: Strategy) => Strategy): void => {
        set((s) => {
          const k = key(symbol);
          const now = Date.now();
          const cur = s.drafts[k] ?? blank(symbol, now);
          return { drafts: { ...s.drafts, [k]: { ...fn(cur), updatedAt: now } } };
        });
      };
      return {
        drafts: {},
        saved: [],
        rate: DEFAULT_RATE,
        addLeg: (symbol, leg) => {
          const made = parseLeg({ ...leg, id: newId() });
          const cur = get().drafts[key(symbol)];
          if (!made || (cur && cur.legs.length >= MAX_LEGS)) return null;
          edit(symbol, (d) => ({ ...d, legs: [...d.legs, made] }));
          return made;
        },
        updateLeg: (symbol, id, patch) =>
          edit(symbol, (d) => ({
            ...d,
            legs: d.legs.map((l) => (l.id === id ? (parseLeg({ ...l, ...patch }) ?? l) : l)),
          })),
        removeLeg: (symbol, id) =>
          edit(symbol, (d) => ({ ...d, legs: d.legs.filter((l) => l.id !== id) })),
        setLegs: (symbol, legs) => edit(symbol, (d) => ({ ...d, legs: cleanLegs(legs) })),
        setMultiplier: (symbol, multiplier) => {
          if (!fin(multiplier) || multiplier <= 0) return;
          edit(symbol, (d) => ({ ...d, multiplier }));
        },
        setRate: (rate) => {
          if (fin(rate) && rate >= -0.05 && rate <= 1) set({ rate });
        },
        save: (symbol, name) => {
          const draft = get().drafts[key(symbol)];
          if (!draft || draft.legs.length === 0) return null;
          const now = Date.now();
          const copy: Strategy = {
            ...draft,
            id: newId(),
            name: name.trim().slice(0, MAX_NAME) || draft.symbol,
            createdAt: now,
            updatedAt: now,
          };
          const all = [...get().saved, copy];
          const dropped = all.length - MAX_SAVED;
          set({ saved: dropped > 0 ? all.slice(dropped) : all });
          return { strategy: copy, dropped: dropped > 0 };
        },
        load: (id) => {
          const found = get().saved.find((s) => s.id === id);
          if (!found) return null;
          const now = Date.now();
          const draft: Strategy = {
            ...found,
            id: newId(),
            legs: found.legs.map((l) => ({ ...l, id: newId() })),
            updatedAt: now,
          };
          set((s) => ({ drafts: { ...s.drafts, [key(found.symbol)]: draft } }));
          return draft;
        },
        rename: (id, name) => {
          const n = name.trim().slice(0, MAX_NAME);
          if (!n) return;
          set((s) => ({ saved: s.saved.map((x) => (x.id === id ? { ...x, name: n } : x)) }));
        },
        deleteSaved: (id) => set((s) => ({ saved: s.saved.filter((x) => x.id !== id) })),
        clear: (symbol) =>
          set((s) => {
            const { [key(symbol)]: _gone, ...rest } = s.drafts;
            return { drafts: rest };
          }),
      };
    },
    {
      name: 'tickerglass-options-strategies',
      version: 1,
      partialize: (s) => ({ drafts: s.drafts, saved: s.saved, rate: s.rate }),
      merge: (stored, current) => ({ ...current, ...parseStored(stored) }),
    },
  ),
);

/** The symbol's draft, or null before the first leg. */
export const selectDraft =
  (symbol: string) =>
  (s: Pick<StrategyState, 'drafts'>): Strategy | null =>
    s.drafts[key(symbol)] ?? null;
