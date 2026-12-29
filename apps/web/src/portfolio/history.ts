/** The top curve: portfolio value over the range, with the same money put into the benchmark. */
import type { PerformancePoint } from '@tickerglass/portfolio';
import { sliceRange, type RangeId } from './range';

export interface ValueCurve {
  times: number[];
  value: number[];
  /** Null when the benchmark does not cover the whole range. */
  benchmark: number[] | null;
}

/**
 * Starts both at the range's first value; every later deposit or withdrawal (buys and sells when
 * no cash is recorded) goes into the benchmark too.
 */
export function valueCurve(points: readonly PerformancePoint[], range: RangeId): ValueCurve | null {
  const sliced = sliceRange(points, range);
  if (!sliced || sliced.points.length < 2) return null;
  const tail = points.slice(points.length - sliced.points.length);
  let benchmark: number[] | null = null;
  if (sliced.benchmarkReturn !== undefined) {
    let v = tail[0]!.value;
    benchmark = [v];
    for (let i = 1; i < tail.length; i++) {
      const growth = (100 + tail[i]!.benchmark!) / (100 + tail[i - 1]!.benchmark!);
      v = v * growth + tail[i]!.netFlow;
      benchmark.push(v);
    }
  }
  return { times: tail.map((p) => p.t), value: tail.map((p) => p.value), benchmark };
}
