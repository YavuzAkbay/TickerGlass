/** Relative Rotation Graph: sources, benchmark, colours (pure; the card is docs/overview.md). */
import { isExpressionSymbol } from '@tickerglass/engine';
import { isBreadthSymbol } from '../breadth/symbol';
import { isLocalSymbol } from '../localdata/symbol';
import { isStatsSymbol } from '../statistics/symbol';
import type { WatchlistEntry } from '../watchlist/types';
import type { RrgFrame } from './math';

export const RRG_FRAMES: readonly RrgFrame[] = ['weekly', 'daily'];
export const DEFAULT_RRG_FRAME: RrgFrame = 'weekly';
export const isRrgFrame = (v: unknown): v is RrgFrame =>
  typeof v === 'string' && (RRG_FRAMES as readonly string[]).includes(v);

export const MIN_TAIL = 1;
export const MAX_TAIL = 20;
export const DEFAULT_TAIL = 8;
/** Whole number in range, else the default. */
export const parseTail = (v: unknown): number =>
  typeof v === 'number' && Number.isInteger(v) && v >= MIN_TAIL && v <= MAX_TAIL ? v : DEFAULT_TAIL;

export const BENCHMARKS = ['SPY', 'QQQ', '^GSPC'] as const;
export const DEFAULT_BENCHMARK = 'SPY';

const BENCH_RE = /^[A-Z0-9.\-=^]{1,20}$/;
/** Upper-cased plain provider symbol usable as a benchmark; null for anything else. */
export function normalizeBenchmark(v: unknown): string | null {
  if (typeof v !== 'string') return null;
  const s = v.trim().toUpperCase();
  return BENCH_RE.test(s) && !isExpressionSymbol(s) ? s : null;
}

/** Members shown at most (first plain symbols of a watchlist). */
export const MAX_MEMBERS = 20;

export const SOURCE_SECTORS = 'sectors';
export const LIST_PREFIX = 'list:';
export const listSource = (id: string): string => `${LIST_PREFIX}${id}`;
/** `sectors` or `list:<id>`. */
export const isRrgSource = (v: unknown): v is string =>
  typeof v === 'string' &&
  (v === SOURCE_SECTORS ||
    (v.startsWith(LIST_PREFIX) && v.length > LIST_PREFIX.length && v.length <= 80));

/** Hidden symbols kept per source: bounded so the stored prefs stay small. */
const MAX_HIDDEN_SOURCES = 50;
export function parseHidden(v: unknown): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return out;
  for (const [k, list] of Object.entries(v)) {
    if (Object.keys(out).length >= MAX_HIDDEN_SOURCES) break;
    if (!isRrgSource(k) || !Array.isArray(list)) continue;
    const syms = list.filter((s): s is string => typeof s === 'string' && s.length <= 32);
    if (syms.length) out[k] = [...new Set(syms)].slice(0, 100);
  }
  return out;
}

/** Plain symbols of a watchlist (no sections, expressions, `BREADTH:`, `LOCAL:` or `STATS:`), first `MAX_MEMBERS`. */
export function listMembers(entry: Pick<WatchlistEntry, 'items'>): {
  symbols: string[];
  capped: boolean;
} {
  const seen = new Set<string>();
  for (const it of entry.items) {
    if (it.type !== 'symbol') continue;
    const s = it.symbol.toUpperCase();
    if (isExpressionSymbol(s) || isBreadthSymbol(s) || isLocalSymbol(s) || isStatsSymbol(s))
      continue;
    seen.add(s);
  }
  const all = [...seen];
  return { symbols: all.slice(0, MAX_MEMBERS), capped: all.length > MAX_MEMBERS };
}

// Categorical colours (the portfolio allocation hues, a darker and a lighter ring after eight).
const HUES = [232, 160, 38, 335, 195, 270, 95, 15];
const SATS = [70, 55, 85, 65, 70, 55, 45, 75];
const LIGHTS = [72, 55, 62, 68, 58, 70, 58, 64];
const RING_SHIFT = [0, -17, 10];
export function seriesColor(i: number): string {
  const k = ((i % HUES.length) + HUES.length) % HUES.length;
  const ring = Math.floor(i / HUES.length) % RING_SHIFT.length;
  return `hsl(${HUES[k]} ${SATS[k]}% ${LIGHTS[k]! + RING_SHIFT[ring]!}%)`;
}

/** Tails of the third colour ring on are dashed, so a long list stays tellable apart. */
export const seriesDash = (i: number): string | undefined =>
  Math.floor(i / HUES.length) >= 2 ? '4 3' : undefined;

/**
 * Prefs without the rotation state of lists that no longer exist: the source falls back to the
 * sectors and hidden symbols of gone sources are dropped. Same object when nothing changes.
 */
export function pruneRrg<T extends { rrgSource: string; rrgHidden: Record<string, string[]> }>(
  prefs: T,
  listIds: readonly string[],
): T {
  const alive = (src: string) =>
    src === SOURCE_SECTORS || listIds.includes(src.slice(LIST_PREFIX.length));
  const keys = Object.keys(prefs.rrgHidden);
  if (alive(prefs.rrgSource) && keys.every(alive)) return prefs;
  return {
    ...prefs,
    rrgSource: alive(prefs.rrgSource) ? prefs.rrgSource : SOURCE_SECTORS,
    rrgHidden: Object.fromEntries(Object.entries(prefs.rrgHidden).filter(([k]) => alive(k))),
  };
}
