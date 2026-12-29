/**
 * Run a strategy on a chart (docs/backtest.md §5): rules read the chart's
 * computed study outputs (or the same indicator computed here when it is not on
 * the chart), fills use the raw time bars, trades become chart markers.
 */
import {
  buildSignals,
  runBacktest,
  type BacktestBars,
  type IndicatorOperand,
  type Strategy,
  type Trade,
} from '@tickerglass/backtest';
import { BRICK_TYPES, type Chart, type ChartMarker } from '@tickerglass/engine';
import type { IndicatorState } from '../indicators/model';
import type { Reading } from './background';
import { canCompute, computeValues } from './compute';
import { stableJson } from './stableJson';
import type { BacktestRun, RunProblem } from './store';

export const BACKTEST_MARKER_GROUP = 'backtest-trades';
const UP = '#34c38f';
const DOWN = '#f2626b';
/** Newest trades drawn on the chart (each draws two markers). */
const MAX_MARKED_TRADES = 400;

/**
 * Chart study id for an operand: the same instance id, else an instance of
 * the same type with the same inputs (the strategy was built on another chart).
 */
export function findInstance(
  op: Pick<IndicatorOperand, 'instanceId' | 'type' | 'inputs'>,
  instances: readonly Pick<IndicatorState, 'id' | 'type' | 'inputs'>[],
): string | null {
  const same = instances.find((i) => i.id === op.instanceId && i.type === op.type);
  if (same) return same.id;
  const want = stableJson(op.inputs);
  return instances.find((i) => i.type === op.type && stableJson(i.inputs) === want)?.id ?? null;
}

/** The operand with the settings that count: those of the chart's instance it follows, if any. */
export function effectiveOperand(
  op: IndicatorOperand,
  instances: readonly Pick<IndicatorState, 'id' | 'type' | 'inputs'>[],
): IndicatorOperand {
  const inst = instances.find((i) => i.id === op.instanceId && i.type === op.type);
  return inst ? { ...op, inputs: inst.inputs } : op;
}

export type BacktestProblem = 'chartType' | 'loading' | 'bars';

export class BacktestError extends Error {
  constructor(
    readonly problem: BacktestProblem,
    message: string,
  ) {
    super(message);
  }
}

function chartBars(chart: Chart): BacktestBars {
  if (BRICK_TYPES.has(chart.chartType))
    throw new BacktestError(
      'chartType',
      'Testing needs a chart where each bar is a period of time.',
    );
  // Heikin Ashi bars are index-aligned with the time bars: rules see what the chart shows,
  // fills use real prices.
  const s = chart.rawStore;
  if (chart.store.length !== s.length)
    throw new BacktestError('loading', 'The chart is still loading. Try again in a moment.');
  const n = s.length;
  if (n < 2) throw new BacktestError('bars', 'Not enough bars on the chart to test anything.');
  return {
    length: n,
    time: s.time.subarray(0, n),
    open: s.open.subarray(0, n),
    high: s.high.subarray(0, n),
    low: s.low.subarray(0, n),
    close: s.close.subarray(0, n),
  };
}

export interface RunDeps {
  chart: Chart;
  instances: readonly IndicatorState[];
  decimals: number;
  /** Exchange session, for indicators that reset with it. */
  session?: string | null;
  /** Indicators that need more than the chart's bars. */
  background?: (op: IndicatorOperand) => Reading;
  now?: () => number;
}

export function runOnChart(strategy: Strategy, deps: RunDeps): BacktestRun {
  const { chart, instances } = deps;
  const bars = chartBars(chart);
  // The bars the chart's indicators see (Heikin Ashi included).
  const shown = chart.store;
  const columns = {
    time: shown.time.subarray(0, bars.length),
    open: shown.open.subarray(0, bars.length),
    high: shown.high.subarray(0, bars.length),
    low: shown.low.subarray(0, bars.length),
    close: shown.close.subarray(0, bars.length),
    volume: shown.volume.subarray(0, bars.length),
  };
  const env = {
    timezone: chart.timezone,
    session: deps.session ?? null,
    interval: chart.getInterval(),
  };
  const problems: RunProblem[] = [];
  const resolve = (op: IndicatorOperand): ArrayLike<number> | null => {
    const id = findInstance(op, instances);
    const data = id ? chart.getStudyData(id) : null;
    const values = data?.current ? data.values[op.outputId] : undefined;
    if (data && values) return values.subarray(0, Math.min(data.length, bars.length));
    // Not on the chart (or not computed yet).
    const reads = effectiveOperand(op, instances);
    const own = computeValues(reads, columns, env)?.[op.outputId];
    if (own || !deps.background || canCompute(reads)) return own ?? null;
    const got = deps.background(reads);
    if ('loading' in got) throw new BacktestError('loading', 'Still loading data for this rule.');
    if ('values' in got) return got.values;
    problems.push({ title: op.title, message: got.problem });
    return null;
  };
  const { signals, missing } = buildSignals(strategy, bars, resolve);
  const result = runBacktest(bars, signals, strategy.settings);
  return {
    strategyId: strategy.id,
    symbol: chart.getSymbol(),
    interval: chart.getInterval(),
    ranAt: (deps.now ?? Date.now)(),
    result,
    time: Array.from(bars.time as ArrayLike<number>),
    close: Array.from(bars.close as ArrayLike<number>),
    missing,
    problems,
    decimals: deps.decimals,
    timezone: chart.timezone,
  };
}

function fmt(v: number, d: number): string {
  return Number.isFinite(v) ? v.toFixed(d) : '—';
}

export function tradeMarkers(trades: readonly Trade[], decimals: number): ChartMarker[] {
  const out: ChartMarker[] = [];
  for (const t of trades.slice(-MAX_MARKED_TRADES)) {
    const long = t.side === 'long';
    out.push({
      id: `bt-${t.n}-in`,
      time: t.entryTime,
      position: long ? 'belowBar' : 'aboveBar',
      color: long ? UP : DOWN,
      shape: long ? 'arrowUp' : 'arrowDown',
      tooltip: `#${t.n} ${long ? 'Long' : 'Short'} ${t.qty} @ ${fmt(t.entryPrice, decimals)}`,
    });
    if (t.exitReason === 'open') continue;
    out.push({
      id: `bt-${t.n}-out`,
      time: t.exitTime,
      position: 'price',
      price: t.exitPrice,
      color: t.pnl >= 0 ? UP : DOWN,
      shape: 'circle',
      tooltip: `#${t.n} exit (${t.exitReason}) @ ${fmt(t.exitPrice, decimals)}: ${t.pnl >= 0 ? '+' : ''}${fmt(t.pnl, 2)}`,
    });
  }
  return out;
}

/** Draw (or clear, with null) a run's trades on the chart. */
export function showRun(chart: Chart | null, run: BacktestRun | null): void {
  if (!chart) return;
  if (!run) {
    chart.setMarkers(BACKTEST_MARKER_GROUP, []);
    return;
  }
  const all = run.result.openTrade
    ? [...run.result.trades, run.result.openTrade]
    : run.result.trades;
  chart.setMarkers(BACKTEST_MARKER_GROUP, tradeMarkers(all, run.decimals));
}
