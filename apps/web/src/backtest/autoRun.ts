/**
 * Re-run the open strategy shortly after anything it reads changes. The test runs here in the
 * browser, so it is normally immediate; a strategy that proves slow goes back to a Run button.
 */
import { strategyOperands, type IndicatorOperand, type Strategy } from '@tickerglass/backtest';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useIndicatorStore } from '../indicators/store';
import type { IndicatorState } from '../indicators/model';
import { getActiveSession, getChart, useChartStore } from '../store/chart';
import { useChartView } from '../store/chartView';
import { createBackground, type Background } from './background';
import { canCompute } from './compute';
import { hasEntry } from './describe';
import { BacktestError, effectiveOperand, runOnChart, showRun, type BacktestProblem } from './run';
import { useBacktestRun } from './store';

export const DEBOUNCE_MS = 300;
/** A run that blocks longer than this is not repeated on its own. */
const SLOW_MS = 250;
/** Indicators compute in a worker: look again after they had time to deliver. */
const SETTLE_MS = 900;
const MAX_TRIES = 20;

/** Run once on the active chart and publish the result (or why there is none). */
function execute(
  strategy: Strategy,
  retrying: boolean,
  background: Background | null,
): 'done' | 'waiting' {
  const chart = getChart();
  const fail = (error: string, problem: BacktestProblem | null = null) => {
    useBacktestRun.getState().set({ run: null, error, problem });
    showRun(chart, null);
  };
  if (!chart) {
    if (retrying) return 'waiting';
    fail('No chart.');
    return 'done';
  }
  try {
    const info = useChartStore.getState().symbolInfo;
    const hint = info?.priceHint;
    const run = runOnChart(strategy, {
      chart,
      session: info?.session ?? null,
      instances: useIndicatorStore.getState().instances,
      ...(background ? { background: background.read } : {}),
      decimals: typeof hint === 'number' && Number.isInteger(hint) && hint >= 0 ? hint : 2,
    });
    useBacktestRun.getState().set({ run, error: null, problem: null });
    showRun(chart, run);
    // An operand on the chart but not computed yet counts as missing until it is.
    return run.missing.length && retrying ? 'waiting' : 'done';
  } catch (e) {
    // "Still loading" passes on its own.
    if (e instanceof BacktestError && retrying) return 'waiting';
    if (e instanceof BacktestError) fail(e.message, e.problem);
    else fail(`Backtest failed: ${String(e)}`);
    return 'done';
  }
}

/** The rules' indicators that the tester cannot work out from the chart's bars alone. */
export const backgroundOperands = (
  strategy: Strategy | null,
  instances: readonly IndicatorState[],
): IndicatorOperand[] =>
  strategy
    ? strategyOperands(strategy)
        .map((op) => effectiveOperand(op, instances))
        .filter((op) => !canCompute(op))
    : [];

/** Computes those out of sight while a strategy needs them; `version` counts what arrived. */
function useBackground(strategy: Strategy | null, instances: readonly IndicatorState[]) {
  const chart = useChartStore((s) => s.chart);
  const wanted = useMemo(() => backgroundOperands(strategy, instances), [strategy, instances]);
  const [version, setVersion] = useState(0);
  const ref = useRef<Background | null>(null);
  const needed = wanted.length > 0;
  useEffect(() => {
    const session = getActiveSession();
    if (!needed || !chart || session?.chart !== chart) return;
    const background = createBackground(session, () => setVersion((n) => n + 1));
    ref.current = background;
    return () => {
      ref.current = null;
      background.destroy();
    };
  }, [needed, chart]);
  useEffect(() => ref.current?.want(wanted, instances), [wanted, instances, chart]);
  return { ref, version };
}

export function useAutoRun(strategy: Strategy | null) {
  const chart = useChartStore((s) => s.chart);
  const symbol = useChartView((s) => s.symbol);
  const interval = useChartView((s) => s.interval);
  // ChartView hands it to the engine as the store changes, so it is applied before this re-runs.
  const chartType = useChartView((s) => s.chartType);
  const instances = useIndicatorStore((s) => s.instances);
  const { ref: background, version } = useBackground(strategy, instances);
  const [bars, setBars] = useState(0);
  const [pending, setPending] = useState(false);
  const [slow, setSlow] = useState<string | null>(null);
  // Read by the effect without restarting it.
  const slowRef = useRef<string | null>(null);

  // New history (a load, or older bars on scroll), not live ticks.
  useEffect(() => {
    if (!chart) return;
    const bump = () => setBars((n) => n + 1);
    const offLoad = chart.on('dataLoaded', bump);
    const offSeries = chart.on('seriesChange', (c) => c.kind === 'prepend' && bump());
    return () => {
      offLoad();
      offSeries();
    };
  }, [chart]);

  const timed = useCallback(
    (s: Strategy, retrying: boolean) => {
      const from = performance.now();
      const state = execute(s, retrying, background.current);
      const slowNow = performance.now() - from > SLOW_MS ? s.id : null;
      slowRef.current = slowNow;
      setSlow(slowNow);
      return state;
    },
    [background],
  );

  useEffect(() => {
    if (!strategy || !hasEntry(strategy)) {
      useBacktestRun.getState().set({ run: null, error: null, problem: null });
      showRun(getChart(), null);
      return;
    }
    if (slowRef.current === strategy.id) return;
    let timer = 0;
    let tries = 0;
    const attempt = () => {
      const state = timed(strategy, ++tries < MAX_TRIES);
      setPending(state === 'waiting');
      if (slowRef.current === strategy.id) return;
      if (state === 'waiting') timer = window.setTimeout(attempt, DEBOUNCE_MS);
      else if (tries === 1) timer = window.setTimeout(() => timed(strategy, false), SETTLE_MS);
    };
    timer = window.setTimeout(() => {
      setPending(true);
      // A frame for the dimmed state to paint before the test blocks.
      timer = window.setTimeout(attempt, 0);
    }, DEBOUNCE_MS);
    return () => {
      window.clearTimeout(timer);
      setPending(false);
    };
  }, [strategy, chart, symbol, interval, chartType, instances, bars, version, timed]);

  return {
    pending,
    /** True when this strategy only runs on request. */
    manual: !!strategy && slow === strategy.id,
    runNow: () => strategy && timed(strategy, false),
  };
}
