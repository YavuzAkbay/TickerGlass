/** The `BREADTH:` namespace of market-breadth series (docs/breadth.md). Pure, no imports. */

export const BREADTH_PREFIX = 'BREADTH:';
/** Total length of `BREADTH:<UNIVERSE>.<METRIC>`. */
export const MAX_BREADTH_SYMBOL = 32;

/** True for an upper-case `BREADTH:` symbol (whether or not it names a stored series). */
export const isBreadthSymbol = (symbol: string): boolean => symbol.startsWith(BREADTH_PREFIX);
