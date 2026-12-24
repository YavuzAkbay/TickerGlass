/** The `STATS:` namespace of official statistics (docs/statistics.md). */
import { tryParseSymbolExpression } from '@tickerglass/engine';

export const STATS_PREFIX = 'STATS:';

/** True for an upper-case `STATS:` symbol (whether or not it names a published series). */
export const isStatsSymbol = (symbol: string): boolean => symbol.startsWith(STATS_PREFIX);

/** The country code of a `STATS:` symbol: `TR` of `STATS:TR.PRODUCER`. */
export const areaOf = (symbol: string): string =>
  symbol.slice(STATS_PREFIX.length).split('.')[0] ?? '';

/** The distinct `STATS:` symbols read by `texts` (symbols or expressions), in order. */
export function statsSymbolsIn(texts: readonly string[]): string[] {
  const out = new Set<string>();
  for (const text of texts) {
    if (!text.includes(STATS_PREFIX)) continue;
    const parsed = tryParseSymbolExpression(text);
    for (const s of parsed.ok ? parsed.value.symbols : [text]) if (isStatsSymbol(s)) out.add(s);
  }
  return [...out];
}
