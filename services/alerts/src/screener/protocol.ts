/** Wire types of the screener script routes (`/api/screener/scripts/{work,bars,results}`). */

/** One due script column: which script, which output, and the symbols to evaluate. */
export interface ScreenerWork {
  columnId: string;
  ownerId: string;
  /** Identifies this run; results for a key that is no longer current are answered 409. */
  key: string;
  scriptId: string;
  revision: number;
  source: string;
  manifest: unknown;
  inputs: Record<string, unknown>;
  output: string;
  symbols: string[];
  /** Last completed day of the bars, YYYY-MM-DD. */
  asOf: string;
}

export interface ScreenerSeries {
  time: number[];
  open: number[];
  high: number[];
  low: number[];
  close: number[];
  volume: number[];
  /** IANA exchange timezone of the symbol ('UTC' for crypto). */
  timezone?: string;
  /** Regular session "HHMM-HHMM" in exchange time; it may wrap midnight (futures). */
  session?: string | null;
}

export interface ScreenerBars {
  /** A symbol without bars is omitted. */
  series: Record<string, ScreenerSeries>;
}

export interface ScreenerValue {
  symbol: string;
  value: number | null;
  prev: number | null;
}

export interface ScreenerResults {
  columnId: string;
  ownerId: string;
  key: string;
  values: ScreenerValue[];
  /** Running total of the run. */
  failed: number;
  done: boolean;
  error: string | null;
}
