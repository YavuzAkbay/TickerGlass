/** `GET /api/calendar/macro`: the US economic release schedule. */
import { nyDay } from './macroDays';
import { createRequestCache, type Query } from './requestCache';

/** Minimum impact level asked for; `low` is everything. */
export const MACRO_IMPACTS = ['low', 'medium', 'high'] as const;
export type MacroImpact = (typeof MACRO_IMPACTS)[number];

export interface MacroParams {
  /** 1..90. */
  days: number;
  impact: MacroImpact;
}

export interface MacroItem {
  slug: string;
  title: string;
  /** Reference period of the release, when the source names one. */
  period: string | null;
  impact: MacroImpact;
  /** Unix seconds (UTC). */
  t: number;
  source: string;
}

export interface MacroSource {
  id: 'bea' | 'census' | 'fed' | 'bls' | 'claims';
  ok: boolean;
  /** Unix seconds (UTC). */
  updatedAt: number | null;
  /** Last date the source's schedule reaches (inclusive), `YYYY-MM-DD`. */
  coveredUntil: string | null;
}

export interface MacroResponse {
  /** False when the server has the economic calendar turned off. */
  enabled: boolean;
  /** Unix seconds (UTC). */
  start: number;
  /** Unix seconds (UTC), exclusive: a New York midnight. */
  end: number;
  /** Soonest first. */
  items: MacroItem[];
  sources: MacroSource[];
}

export const macroCache = createRequestCache<MacroResponse>('/calendar/macro');

export const macroQuery = (p: MacroParams): Query => ({ days: p.days, impact: p.impact });

/** True when a source failed or its schedule stops before the last day of the asked range. */
export function hasMacroGap(r: Pick<MacroResponse, 'end' | 'sources'>): boolean {
  const lastDay = nyDay(r.end - 1);
  return r.sources.some((s) => !s.ok || (s.coveredUntil !== null && s.coveredUntil < lastDay));
}
