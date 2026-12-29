/** Geometry of the scatter view: axis scales and label placement. Pure. */

export interface Axis {
  min: number;
  max: number;
  log: boolean;
}

const LOG_SPAN = 50;

/** Domain over all values with a little air; log when positive values span a wide ratio. */
export function axisOf(values: readonly number[]): Axis {
  let min = Math.min(...values);
  let max = Math.max(...values);
  if (!values.length) [min, max] = [0, 1];
  if (max <= min) [min, max] = [min - (Math.abs(min) || 1) / 2, max + (Math.abs(max) || 1) / 2];
  if (min > 0 && max / min > LOG_SPAN) return { min: min / 1.2, max: max * 1.2, log: true };
  const pad = (max - min) * 0.04;
  return { min: min - pad, max: max + pad, log: false };
}

/** Where a value sits on an axis, 0..1. */
export const fraction = (a: Axis, v: number): number =>
  a.log ? Math.log(v / a.min) / Math.log(a.max / a.min) : (v - a.min) / (a.max - a.min);

export const valueAt = (a: Axis, f: number): number =>
  a.log ? a.min * (a.max / a.min) ** f : a.min + (a.max - a.min) * f;

export interface Dot {
  symbol: string;
  x: number;
  y: number;
  r: number;
}

export interface Label {
  symbol: string;
  x: number;
  y: number;
  anchor: 'start' | 'end';
}

const CHAR_W = 7;
const LABEL_H = 13;

/**
 * Labels for as many dots as fit without covering each other, in the order given (the focused
 * and the largest first): to the right of the dot, else to its left, else none.
 */
export function placeLabels(dots: readonly Dot[], width: number): Label[] {
  const taken: [number, number, number, number][] = [];
  const out: Label[] = [];
  for (const d of dots) {
    const w = d.symbol.length * CHAR_W;
    for (const anchor of ['start', 'end'] as const) {
      const x = anchor === 'start' ? d.x + d.r + 3 : d.x - d.r - 3;
      const x0 = anchor === 'start' ? x : x - w;
      const box: [number, number, number, number] = [
        x0,
        d.y - LABEL_H / 2,
        x0 + w,
        d.y + LABEL_H / 2,
      ];
      if (box[0] < 0 || box[2] > width) continue;
      if (taken.some(([a, b, c, e]) => box[0] < c && box[2] > a && box[1] < e && box[3] > b))
        continue;
      taken.push(box);
      out.push({ symbol: d.symbol, x, y: d.y + 4, anchor });
      break;
    }
  }
  return out;
}
