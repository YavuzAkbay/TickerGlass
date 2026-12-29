/** The indicator list as people browse it: categories in a fixed order, and search. */
import type { AnyIndicatorDefinition, IndicatorCategory } from '@tickerglass/indicators';
import {
  Activity,
  ArrowLeftRight,
  ChartColumn,
  Gauge,
  Landmark,
  Spline,
  TrendingUp,
  Waves,
  type LucideIcon,
} from 'lucide-react';

/** Canonical category order of the rail and of grouped views. */
export const CATEGORIES: { id: IndicatorCategory; label: string; icon: LucideIcon }[] = [
  { id: 'movingAverage', label: 'Moving averages', icon: Spline },
  { id: 'trend', label: 'Trend', icon: TrendingUp },
  { id: 'momentum', label: 'Momentum', icon: Activity },
  { id: 'volatility', label: 'Volatility', icon: Gauge },
  { id: 'bands', label: 'Channels', icon: ArrowLeftRight },
  { id: 'volume', label: 'Volume', icon: ChartColumn },
  { id: 'other', label: 'Other', icon: Waves },
  { id: 'financials', label: 'Financials', icon: Landmark },
];

export interface Section {
  key: string;
  title: string;
  defs: AnyIndicatorDefinition[];
}

/** Groups defs by category, keeping the canonical category order. */
export function groupByCategory(defs: AnyIndicatorDefinition[]): Section[] {
  return CATEGORIES.map((c) => ({
    key: c.id,
    title: c.label,
    defs: defs.filter((d) => d.category === c.id),
  })).filter((s) => s.defs.length > 0);
}

export const wordsOf = (query: string): string[] =>
  query.toLowerCase().split(/\s+/).filter(Boolean);

/** Case-insensitive match of every query word against name, short name, id and keywords. */
export function matchesQuery(def: AnyIndicatorDefinition, query: string): boolean {
  const hay = [def.name, def.shortName, def.id, ...(def.keywords ?? [])].join(' ').toLowerCase();
  return wordsOf(query).every((w) => hay.includes(w));
}

/** How well `def` answers `query` (lower is better); null when it does not match. */
function searchRank(def: AnyIndicatorDefinition, query: string): number | null {
  const words = wordsOf(query);
  const q = words.join(' ');
  const name = def.name.toLowerCase();
  const short = def.shortName.toLowerCase();
  if (short === q || name === q || def.id === q) return 0;
  if (short.startsWith(q)) return 1;
  if (name.startsWith(q)) return 2;
  const nameWords = name.split(/[^a-z0-9%]+/);
  if (words.every((w) => nameWords.some((n) => n.startsWith(w)))) return 3;
  if (words.every((w) => `${name} ${short}`.includes(w))) return 4;
  if (matchesQuery(def, query)) return 5;
  // Last resort: what it is for ("overbought"). Short words would match everything.
  const hay = [def.name, def.shortName, ...(def.keywords ?? []), def.description ?? '']
    .join(' ')
    .toLowerCase();
  return words.every((w) => w.length >= 4 && hay.includes(w)) ? 6 : null;
}

/** Matches of `query`, best first, so Enter adds the obvious one. */
export function searchIndicators(
  defs: AnyIndicatorDefinition[],
  query: string,
): AnyIndicatorDefinition[] {
  return defs
    .flatMap((def) => {
      const rank = searchRank(def, query);
      return rank === null ? [] : [{ def, rank }];
    })
    .sort((a, b) => a.rank - b.rank || a.def.name.localeCompare(b.def.name))
    .map((m) => m.def);
}
