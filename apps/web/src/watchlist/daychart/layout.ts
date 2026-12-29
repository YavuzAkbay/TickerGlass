/** Geometry of "Today, best to worst": one column per symbol, growing from a zero line. */

export interface DayColumn {
  /** Left edge and width of the column. */
  x: number;
  width: number;
  y: number;
  height: number;
  /** Beyond the scale: cut short and drawn with a break. */
  clamped: boolean;
}

export interface DayLayout {
  /** Distance from one column's left edge to the next. */
  pitch: number;
  zero: number;
  showLabels: boolean;
  showValues: boolean;
  columns: DayColumn[];
}

/** Room a ticker or a value takes above or below the zero line or a column. */
export const LABEL_H = 15;
/** Advance of one 11px character of the number font, rounded up. */
const CHAR_W = 6.7;
const MAX_BAR = 56;
const MAX_GAP = 8;
/** From here on the chart is a histogram of hairlines. */
const HISTOGRAM = 200;
/** An outlier may not flatten the rest: moves past this many typical ones are cut short. */
const OUTLIER_FACTOR = 5;
const MIN_OUTLIER = 2;

/** `BTC-USD` → `BTC`, `GC=F` → `GC`, `^GSPC` → `GSPC`: never cut, only shortened by rule. */
export const shortSymbol = (symbol: string): string =>
  symbol.replace(/^\^/, '').replace(/(=F|=X|-USD|-USDT)$/, '') || symbol;

/** Symbols with a value, best first. */
export function bestFirst(
  symbols: readonly string[],
  value: (symbol: string) => number | null | undefined,
): string[] {
  return symbols
    .flatMap((symbol) => {
      const v = value(symbol);
      return typeof v === 'number' && Number.isFinite(v) ? [{ symbol, v }] : [];
    })
    .sort((a, b) => b.v - a.v || a.symbol.localeCompare(b.symbol))
    .map((x) => x.symbol);
}

/** `held` while the reader is on the chart: it keeps its order, new symbols go to the end. */
export function holdOrder(held: readonly string[] | null, latest: string[]): string[] {
  if (!held) return latest;
  const have = new Set(latest);
  const kept = held.filter((s) => have.has(s));
  const known = new Set(kept);
  return [...kept, ...latest.filter((s) => !known.has(s))];
}

/** Largest move drawn at full length. */
export function outlierCap(values: readonly number[]): number {
  const abs = values.map(Math.abs).sort((a, b) => a - b);
  const typical = abs[Math.floor((abs.length - 1) * 0.75)] ?? 0;
  return Math.max(typical * OUTLIER_FACTOR, MIN_OUTLIER);
}

interface Args {
  values: readonly number[];
  /** Characters of the longest ticker and the longest value text. */
  labelChars: number;
  valueChars: number;
  width: number;
  height: number;
}

export function layoutDayChart({ values, labelChars, valueChars, width, height }: Args): DayLayout {
  const n = values.length;
  const histogram = n >= HISTOGRAM;
  const pitch = Math.min(width / Math.max(1, n), histogram ? 4 : MAX_BAR + MAX_GAP);
  const gap = pitch >= 24 ? MAX_GAP : pitch >= 10 ? 3 : pitch >= 3 ? 1 : 0;
  const bar = Math.max(1, Math.min(histogram ? 2 : MAX_BAR, pitch - gap));
  const showLabels = pitch >= labelChars * CHAR_W + 2;
  const showValues = showLabels && pitch >= valueChars * CHAR_W + 2;

  const cap = outlierCap(values);
  const drawn = values.map((v) => Math.max(-cap, Math.min(cap, v)));
  const hi = Math.max(0, ...drawn);
  const lo = Math.min(0, ...drawn);
  // A ticker sits across the zero line from its column; the value sits at the column's end.
  const valueTop = showValues && hi > 0 ? LABEL_H : 0;
  const valueBottom = showValues && lo < 0 ? LABEL_H : 0;
  const tickerTop = showLabels && values.some((v) => v < 0) ? LABEL_H : 0;
  const tickerBottom = showLabels && values.some((v) => v >= 0) ? LABEL_H : 0;
  const scale = Math.max(
    0,
    Math.min(
      hi > lo ? (height - valueTop - valueBottom) / (hi - lo) : 0,
      hi > 0 ? (height - valueTop - tickerBottom) / hi : Infinity,
      lo < 0 ? (height - tickerTop - valueBottom) / -lo : Infinity,
    ),
  );
  const zero = hi > lo ? Math.max(hi * scale + valueTop, tickerTop) : height / 2;

  const columns = values.map((v, i): DayColumn => {
    const h = Math.max(2, Math.abs(drawn[i]!) * scale);
    return {
      x: i * pitch,
      width: bar,
      y: v > 0 ? zero - h : v < 0 ? zero : zero - 1,
      height: h,
      clamped: Math.abs(v) > cap,
    };
  });
  return { pitch, zero, showLabels, showValues, columns };
}
