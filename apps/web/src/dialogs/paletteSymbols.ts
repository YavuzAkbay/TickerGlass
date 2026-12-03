import type { SymbolSearchResult } from '@tickerglass/engine';

export type SymbolChoice =
  | { result: SymbolSearchResult; typed?: undefined }
  /** The text as typed, for a ticker the search does not list. */
  | { result?: undefined; typed: string };

/**
 * Symbol rows of the command palette: the search results, a listed `ticker` first. A ticker
 * that is not listed stays reachable as the last choice (the only one while nothing is found).
 */
export function symbolChoices(
  results: SymbolSearchResult[],
  ticker: string | null,
): SymbolChoice[] {
  const exact = results.find((r) => r.symbol.toUpperCase() === ticker);
  const ordered = exact ? [exact, ...results.filter((r) => r !== exact)] : results;
  const choices: SymbolChoice[] = ordered.map((result) => ({ result }));
  if (ticker !== null && !exact) choices.push({ typed: ticker });
  return choices;
}
