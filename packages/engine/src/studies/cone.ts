// Cone study outputs (Options Expected Move): curves through time-anchored
// points right of the last bar, from the last bar's price. Drawing, hit testing
// and autoscale share `coneCurves` / `coneRange`.
import type { StudyDrawContext, StudyGeometry } from './render';
import type { Study } from './study';
import type { StudyConeData, StudyConeMeta } from './types';

/** Fill opacity between the start price and a curve. */
export const CONE_FILL_ALPHA = 0.15;

/** One curve of a cone in CSS px; the first point is the cone's origin. */
export interface ConeCurve {
  /** 0 = upper, 1 = lower (index into the output's colours). */
  side: 0 | 1;
  /** Points the curve passes through (origin first). */
  px: number[];
  py: number[];
  /** The smooth curve through them, sampled. */
  x: number[];
  y: number[];
}

/**
 * Slopes dy/dx of a monotone cubic through the points (Fritsch-Carlson), `x`
 * strictly ascending. The curve never overshoots the data between two points.
 */
export function monotoneSlopes(x: readonly number[], y: readonly number[]): number[] {
  const n = x.length;
  const d: number[] = [];
  for (let i = 0; i < n - 1; i++) d.push((y[i + 1]! - y[i]!) / (x[i + 1]! - x[i]!));
  const m: number[] = new Array<number>(n).fill(0);
  if (n < 2) return m;
  m[0] = d[0]!;
  m[n - 1] = d[n - 2]!;
  for (let i = 1; i < n - 1; i++) m[i] = d[i - 1]! * d[i]! > 0 ? (d[i - 1]! + d[i]!) / 2 : 0;
  for (let i = 0; i < n - 1; i++) {
    const di = d[i]!;
    if (di === 0) {
      m[i] = 0;
      m[i + 1] = 0;
      continue;
    }
    const a = m[i]! / di;
    const b = m[i + 1]! / di;
    const s = a * a + b * b;
    if (s > 9) {
      const t = 3 / Math.sqrt(s);
      m[i] = t * a * di;
      m[i + 1] = t * b * di;
    }
  }
  return m;
}

/** The monotone cubic through the points as a polyline (about one sample per 4 px). */
export function sampleCurve(
  x: readonly number[],
  y: readonly number[],
): { x: number[]; y: number[] } {
  const n = x.length;
  if (n < 2) return { x: [...x], y: [...y] };
  const m = monotoneSlopes(x, y);
  const ox: number[] = [x[0]!];
  const oy: number[] = [y[0]!];
  for (let i = 0; i < n - 1; i++) {
    const h = x[i + 1]! - x[i]!;
    const steps = Math.max(2, Math.min(32, Math.ceil(h / 4)));
    for (let k = 1; k <= steps; k++) {
      const t = k / steps;
      const t2 = t * t;
      const t3 = t2 * t;
      ox.push(x[i]! + h * t);
      oy.push(
        (2 * t3 - 3 * t2 + 1) * y[i]! +
          (t3 - 2 * t2 + t) * h * m[i]! +
          (-2 * t3 + 3 * t2) * y[i + 1]! +
          (t3 - t2) * h * m[i + 1]!,
      );
    }
  }
  return { x: ox, y: oy };
}

/**
 * Logical slot of every point right of the last bar: ascending, points on or
 * before the last bar dropped, points sharing a slot (coarse intervals) merged
 * into the later one. Empty when the chart cannot place times (brick charts).
 */
export function conePositions(
  data: StudyConeData,
  logicalOfTime: (t: number) => number,
  origin: number,
): { logical: number[]; index: number[] } {
  const logical: number[] = [];
  const index: number[] = [];
  for (let k = 0; k < data.t.length; k++) {
    const l = logicalOfTime(data.t[k]!);
    if (!Number.isFinite(l) || l <= origin) continue;
    const last = logical.length - 1;
    if (last >= 0 && l === logical[last]) index[last] = k;
    else if (last < 0 || l > logical[last]!) {
      logical.push(l);
      index.push(k);
    }
  }
  return { logical, index };
}

/** Both curves of the cone in CSS px, or null when there is nothing to draw. */
export function coneCurves(dc: StudyGeometry, data: StudyConeData): ConeCurve[] | null {
  const fn = dc.logicalOfTime;
  const n = dc.bars.length;
  if (!fn || n < 1) return null;
  const origin = n - 1;
  const { logical, index } = conePositions(data, fn, origin);
  if (!logical.length) return null;
  const ts = dc.timeScale;
  const ps = dc.priceScale;
  const y0 = ps.priceToY(data.spot);
  if (y0 !== y0) return null;
  const xs = [ts.indexToX(origin), ...logical.map((l) => ts.indexToX(l))];
  const out: ConeCurve[] = [];
  for (const side of [0, 1] as const) {
    const prices = side === 0 ? data.upper : data.lower;
    const py = [y0, ...index.map((k) => ps.priceToY(prices[k]!))];
    if (py.some((v) => v !== v)) return null;
    const curve = sampleCurve(xs, py);
    out.push({ side, px: xs, py, x: curve.x, y: curve.y });
  }
  return out;
}

/**
 * Price bounds of the cone's start and the points within the drawn slots
 * (logical <= `pTo`), for autoscale; null without any, or when the cone starts
 * right of them.
 */
export function coneRange(
  data: StudyConeData,
  logicalOfTime: (t: number) => number,
  origin: number,
  pTo: number,
): { min: number; max: number } | null {
  const { logical, index } = conePositions(data, logicalOfTime, origin);
  if (origin > pTo || !logical.length || !Number.isFinite(data.spot)) return null;
  let min = data.spot;
  let max = data.spot;
  for (let k = 0; k < logical.length; k++) {
    if (logical[k]! > pTo) break;
    const u = data.upper[index[k]!]!;
    const l = data.lower[index[k]!]!;
    min = Math.min(min, u, l);
    max = Math.max(max, u, l);
  }
  return { min, max };
}

export function drawCone(dc: StudyDrawContext, study: Study, o: StudyConeMeta): void {
  const data = study.cones[o.id];
  if (!data) return;
  const curves = coneCurves(dc, data);
  if (!curves) return;
  const { ctx, dpr } = dc;
  const w = Math.max(1, o.lineWidth) * dpr;
  const y0 = curves[0]!.py[0]! * dpr;
  for (const c of curves) {
    const color = o.colors[c.side] ?? '';
    if (!color) continue;
    const last = c.x.length - 1;
    const path = () => {
      ctx.beginPath();
      ctx.moveTo(c.x[0]! * dpr, c.y[0]! * dpr);
      for (let i = 1; i <= last; i++) ctx.lineTo(c.x[i]! * dpr, c.y[i]! * dpr);
    };
    if (o.showFill) {
      path();
      ctx.lineTo(c.x[last]! * dpr, y0);
      ctx.closePath();
      ctx.globalAlpha = CONE_FILL_ALPHA;
      ctx.fillStyle = color;
      ctx.fill();
      ctx.globalAlpha = 1;
    }
    ctx.strokeStyle = color;
    ctx.lineWidth = w;
    ctx.lineJoin = 'round';
    ctx.lineCap = 'butt';
    ctx.setLineDash([]);
    path();
    ctx.stroke();
    // Dotted level from the last point to the right edge.
    const endX = c.x[last]! * dpr;
    if (endX < dc.width * dpr) {
      ctx.setLineDash([w, w * 2]);
      ctx.beginPath();
      ctx.moveTo(endX, c.y[last]! * dpr);
      ctx.lineTo(dc.width * dpr, c.y[last]! * dpr);
      ctx.stroke();
      ctx.setLineDash([]);
    }
    if (o.showMarkers) {
      ctx.fillStyle = color;
      ctx.beginPath();
      const r = (Math.max(1, o.lineWidth) + 2) * dpr;
      for (let k = 1; k < c.px.length; k++) {
        const x = c.px[k]! * dpr;
        const y = c.py[k]! * dpr;
        ctx.moveTo(x + r, y);
        ctx.arc(x, y, r, 0, Math.PI * 2);
      }
      ctx.fill();
    }
  }
}
