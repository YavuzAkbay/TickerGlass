/** Where the `STATS:` series on screen come from, for the label, screenshots and exports. */
import type { Chart } from '@tickerglass/engine';
import { create } from 'zustand';
import { useChartStore } from '../store/chart';
import { getSeriesInfo, type SeriesSource } from './api';
import { statsSymbolsIn } from './symbol';

export interface SeriesInfo {
  symbol: string;
  name: string;
  source: SeriesSource;
}

/** Shown until the server has named the agency: a series is never without a source line. */
export const UNNAMED_SOURCE = 'official statistics agency';

interface State {
  infos: Record<string, SeriesInfo>;
  /** Fetch what is not known yet, or everything in `symbols` again with `fresh`. */
  load: (symbols: readonly string[], fresh?: boolean) => void;
}

const pending = new Set<string>();

export const useSeriesSources = create<State>((set, get) => ({
  infos: {},
  load: (symbols, fresh = false) => {
    for (const symbol of symbols) {
      if (pending.has(symbol) || (!fresh && get().infos[symbol])) continue;
      pending.add(symbol);
      getSeriesInfo(symbol)
        .then((r) => {
          const source = r.source;
          if (source)
            set((s) => ({ infos: { ...s.infos, [symbol]: { symbol, name: r.name, source } } }));
        })
        // The area is off or the server is away: the chart itself says so.
        .catch(() => undefined)
        .finally(() => pending.delete(symbol));
    }
  },
}));

/**
 * `Source: Eurostat` for `symbols` (each agency once), or null when none is a statistic. A
 * calculated series is said to be TickerGlass's: no agency published those numbers.
 */
export function sourceLine(
  symbols: readonly string[],
  infos: Record<string, SeriesInfo> = useSeriesSources.getState().infos,
): string | null {
  const stats = statsSymbolsIn(symbols);
  if (!stats.length) return null;
  const names = (calculated: boolean) => [
    ...new Set(
      stats
        .map((s) => infos[s]?.source)
        .filter((s) => (s?.calculated ?? false) === calculated)
        .map((s) => s?.name ?? UNNAMED_SOURCE),
    ),
  ];
  const [published, calculated] = [names(false), names(true)];
  return [
    ...(published.length ? [`Source: ${published.join(', ')}`] : []),
    ...(calculated.length
      ? [`Calculated by TickerGlass from ${calculated.join(' and ')} data`]
      : []),
  ].join('. ');
}

/** `sourceLine` followed by the notices the licences ask for, for files that leave the app. */
export function sourceNote(
  symbols: readonly string[],
  infos: Record<string, SeriesInfo> = useSeriesSources.getState().infos,
): string | null {
  const line = sourceLine(symbols, infos);
  if (!line) return null;
  const notices = new Set(statsSymbolsIn(symbols).map((s) => infos[s]?.source.statement ?? ''));
  return [line, ...[...notices].filter(Boolean)].join('. ');
}

/** What a language model is told about the statistics in `symbols`; null when there are none. */
export function aiSourceNote(
  symbols: readonly string[],
  infos: Record<string, SeriesInfo> = useSeriesSources.getState().infos,
): string | null {
  const note = sourceNote(symbols, infos);
  if (!note) return null;
  const what = statsSymbolsIn(symbols).flatMap((s) => {
    const info = infos[s];
    return info ? [`${s} is ${info.name} (${info.source.unit})`] : [];
  });
  return [...what, note, 'Name this source when you quote a value'].join('. ');
}

/** `aiSourceNote` for symbols that may not be on a chart: asks the server about them first. */
export async function fetchAiSourceNote(symbols: readonly string[]): Promise<string | null> {
  const infos: Record<string, SeriesInfo> = {};
  await Promise.all(
    statsSymbolsIn(symbols).map(async (symbol) => {
      const r = await getSeriesInfo(symbol).catch(() => null);
      if (r?.source) infos[symbol] = { symbol, name: r.name, source: r.source };
    }),
  );
  return aiSourceNote(symbols, infos);
}

/** The main symbol of `chart` and the ones compared with it. */
export function chartSymbols(chart: Chart): string[] {
  for (const s of useChartStore.getState().sessions.values())
    if (s.chart === chart)
      return [chart.getSymbol(), ...s.compares.getState().items.map((c) => c.symbol)];
  return [chart.getSymbol()];
}
