import type { ChartType } from '@tickerglass/engine';
import { isStatsSymbol } from './symbol';

/** What economic charts are drawn as until the user picks another type. */
export const STATS_CHART_TYPE: ChartType = 'line';

export interface ChartTypes {
  /** What the chart is drawn as. */
  chartType: ChartType;
  /**
   * The type kept for the other kind of symbol: the one for stocks while the chart shows a
   * statistic, the one for statistics otherwise.
   */
  otherChartType: ChartType;
}

/** Both types of a chart moving from one symbol to another; each kind keeps its own. */
export const typesAfter = (from: string, to: string, t: ChartTypes): ChartTypes =>
  isStatsSymbol(from) === isStatsSymbol(to)
    ? { chartType: t.chartType, otherChartType: t.otherChartType }
    : { chartType: t.otherChartType, otherChartType: t.chartType };

/** Both types where only one is known, as in layouts saved before statistics had their own. */
export const typesFor = (symbol: string, chartType: ChartType, other?: ChartType): ChartTypes =>
  other !== undefined
    ? { chartType, otherChartType: other }
    : isStatsSymbol(symbol)
      ? { chartType: STATS_CHART_TYPE, otherChartType: chartType }
      : { chartType, otherChartType: STATS_CHART_TYPE };
