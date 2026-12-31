// Messages between the main thread and the indicator worker (docs/indicators.md §5).
import type { Bar, BarColumns } from '@tickerglass/engine';
import type {
  ConeResult,
  InputValueMap,
  InstanceSpec,
  InstanceStatus,
  OrderFlowColumns,
  OrderFlowVenues,
  RuntimeContext,
} from '@tickerglass/indicators';

export type ToWorker =
  /** Raw timeframe input value -> resolved ('' = chart bars). */
  | { type: 'timeframeMap'; map: Record<string, string> }
  /**
   * Exchange timezone/session and bar intervals (symbol/interval change) and the
   * symbol's event times (null = none; event-anchored VWAP); recomputes as needed.
   */
  | { type: 'context'; context: RuntimeContext }
  | { type: 'add'; spec: InstanceSpec }
  | { type: 'setInputs'; id: string; inputs: InputValueMap }
  | { type: 'remove'; id: string }
  /**
   * SeriesChange 'reset'/'prepend' and resyncs: all displayed bars (copies,
   * transferred). `context`: the new symbol/interval's context, applied
   * together with the bars so the worker computes once (not on the old bars first).
   */
  | {
      type: 'bars';
      revision: number;
      bars: BarColumns;
      context?: RuntimeContext;
      /** Order flow aligned to these bars, applied before the results go out. */
      flows?: { venues: OrderFlowVenues; columns: OrderFlowColumns }[];
    }
  /** SeriesChange 'update' / 'append'. */
  | { type: 'bar'; revision: number; index: number; bar: Bar }
  | { type: 'tfBars'; tf: string; bars: BarColumns }
  | { type: 'tfBar'; tf: string; bar: Bar }
  /**
   * An external symbol's bars aligned to the displayed bars of series
   * `revision` (time = the displayed times; prices NaN where it has no bar).
   */
  | { type: 'extBars'; revision: number; symbol: string; bars: BarColumns }
  /** Aligned rows [from, from + bars length) of an external symbol (live). */
  | { type: 'extUpdate'; revision: number; symbol: string; from: number; bars: BarColumns }
  /** Buy and sell volume of `venues`, aligned to the displayed bars of series `revision`. */
  | { type: 'flow'; revision: number; venues: OrderFlowVenues; columns: OrderFlowColumns }
  /** The aligned rows of `venues` from bar `from` on (live). */
  | {
      type: 'flowUpdate';
      revision: number;
      venues: OrderFlowVenues;
      from: number;
      columns: OrderFlowColumns;
    }
  /** Symbol change: drop all bar data, keep instances. */
  | { type: 'clear' }
  /**
   * Profiling on/off (`?perf=1`): the worker records a `performance.measure`
   * per handled message and reports compute times in `results.ms`.
   */
  | { type: 'profile'; on: boolean };

export interface ResultChange {
  id: string;
  from: number;
  status: InstanceStatus;
  /** Slices [from, length). */
  values: Record<string, Float64Array>;
  colors: Record<string, Uint8Array>;
  /**
   * Cone outputs by id: every change of an instance with a cone output carries
   * them (empty when it has none right now) and they replace the previous ones
   * as a whole; absent for other instances.
   */
  cones?: Record<string, ConeResult>;
}

export type FromWorker =
  | {
      type: 'results';
      revision: number;
      length: number;
      changes: ResultChange[];
      /** While profiling: ms the runtime spent computing these changes. */
      ms?: number;
    }
  /** Timeframe series the runtime needs (after add/setInputs/timeframeMap). */
  | { type: 'timeframes'; timeframes: string[] }
  /** External symbols the runtime needs (after add/setInputs/remove). */
  | { type: 'symbols'; symbols: string[] }
  /**
   * A `bar` index did not fit the worker's series (RangeError from
   * `updateBar`): the host resends all bars. `bars` = number of `bars`
   * messages the worker had handled, so the host can skip resyncs that a
   * resend already in flight answers.
   */
  | { type: 'resync'; revision: number; bars: number }
  /**
   * With `id`: thrown by add/setInputs for that instance (the instance shows
   * the error). Without `id`: fatal (a handler threw unexpectedly or the
   * worker failed to load); the host reports it once and stops resyncing.
   */
  | { type: 'error'; id?: string; message: string };
