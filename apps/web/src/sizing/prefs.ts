import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import { isObj } from '../persist/net';

export type AccountSource = 'manual' | 'portfolio';
export type RiskUnit = 'percent' | 'currency';

export interface SizingPrefs {
  accountSource: AccountSource;
  accountSize: number;
  portfolioId: string | null;
  /** Last known total value of the portfolio (base currency) and when it was read (ms). */
  portfolioValue: number | null;
  portfolioValueAt: number | null;
  risk: number;
  riskUnit: RiskUnit;
  lotSize: number;
  wholeUnits: boolean;
  /** The user saved defaults: only then do new position drawings take these inputs. */
  configured: boolean;
}

interface PrefsState extends SizingPrefs {
  /** Save the inputs of the dialog as the defaults of new position drawings. */
  save: (prefs: Omit<SizingPrefs, 'configured'>) => void;
  /** Remember the live value of the chosen portfolio. */
  setPortfolioValue: (id: string, value: number) => void;
}

export const SIZING_DEFAULTS: SizingPrefs = {
  accountSource: 'manual',
  accountSize: 10000,
  portfolioId: null,
  portfolioValue: null,
  portfolioValueAt: null,
  risk: 1,
  riskUnit: 'percent',
  lotSize: 1,
  wholeUnits: true,
  configured: false,
};

const num = (v: unknown, min: number, fallback: number, strict = false): number =>
  typeof v === 'number' && Number.isFinite(v) && (strict ? v > min : v >= min) ? v : fallback;

/** Validate persisted prefs; invalid fields fall back to the defaults. */
export function parseSizingPrefs(v: unknown): SizingPrefs {
  const out: SizingPrefs = { ...SIZING_DEFAULTS };
  if (!isObj(v)) return out;
  if (v.accountSource === 'manual' || v.accountSource === 'portfolio')
    out.accountSource = v.accountSource;
  out.accountSize = num(v.accountSize, 0, out.accountSize);
  if (typeof v.portfolioId === 'string' && v.portfolioId) out.portfolioId = v.portfolioId;
  if (
    typeof v.portfolioValue === 'number' &&
    Number.isFinite(v.portfolioValue) &&
    v.portfolioValue > 0
  ) {
    out.portfolioValue = v.portfolioValue;
    if (typeof v.portfolioValueAt === 'number' && Number.isFinite(v.portfolioValueAt))
      out.portfolioValueAt = v.portfolioValueAt;
  }
  out.risk = num(v.risk, 0, out.risk);
  if (v.riskUnit === 'percent' || v.riskUnit === 'currency') out.riskUnit = v.riskUnit;
  out.lotSize = num(v.lotSize, 0, out.lotSize, true);
  if (typeof v.wholeUnits === 'boolean') out.wholeUnits = v.wholeUnits;
  if (typeof v.configured === 'boolean') out.configured = v.configured;
  return out;
}

/** Store a live value only for the saved portfolio and when it moved more than 0.5%. */
export function shouldStoreValue(
  p: Pick<SizingPrefs, 'portfolioId' | 'portfolioValue'>,
  id: string,
  value: number,
): boolean {
  if (p.portfolioId !== id) return false;
  return p.portfolioValue === null || Math.abs(value - p.portfolioValue) / p.portfolioValue > 0.005;
}

/** The account size the prefs resolve to: the portfolio's last known value, else the manual one. */
export function resolveAccount(p: SizingPrefs): number {
  return p.accountSource === 'portfolio' && p.portfolioValue !== null
    ? p.portfolioValue
    : p.accountSize;
}

/** Style keys a new position drawing takes from the prefs (empty until defaults were saved). */
export function positionStyleFromPrefs(p: SizingPrefs): Record<string, string | number | boolean> {
  if (!p.configured) return {};
  return {
    accountSize: Math.round(resolveAccount(p) * 100) / 100,
    risk: p.risk,
    riskUnit: p.riskUnit,
    lotSize: p.lotSize,
    wholeUnits: p.wholeUnits,
  };
}

/** Local to this browser (not synced). */
export const useSizingPrefs = create<PrefsState>()(
  persist(
    (set) => ({
      ...SIZING_DEFAULTS,
      save: (prefs) => set({ ...parseSizingPrefs({ ...prefs, configured: true }) }),
      setPortfolioValue: (id, value) => {
        if (!Number.isFinite(value) || value <= 0) return;
        set((s) =>
          shouldStoreValue(s, id, value)
            ? { portfolioValue: value, portfolioValueAt: Date.now() }
            : s,
        );
      },
    }),
    {
      name: 'tickerglass-sizing-prefs',
      version: 1,
      partialize: (s) => ({
        accountSource: s.accountSource,
        accountSize: s.accountSize,
        portfolioId: s.portfolioId,
        portfolioValue: s.portfolioValue,
        portfolioValueAt: s.portfolioValueAt,
        risk: s.risk,
        riskUnit: s.riskUnit,
        lotSize: s.lotSize,
        wholeUnits: s.wholeUnits,
        configured: s.configured,
      }),
      merge: (persisted, current) => ({ ...current, ...parseSizingPrefs(persisted) }),
    },
  ),
);
