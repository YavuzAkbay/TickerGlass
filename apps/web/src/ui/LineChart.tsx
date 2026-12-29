import { useState, type PointerEvent, type ReactNode } from 'react';
import { useWidth } from './useWidth';
import './section.css';

export interface LineSeries {
  name: string;
  values: readonly (number | null)[];
  /** `text` (default), `accent`, `muted` (dashed reference), or a price direction. */
  tone?: 'text' | 'accent' | 'muted' | 'up' | 'down';
}

interface LineChartProps {
  /** Drawn first to last; the first one gets the filled area. All have the same length. */
  series: readonly LineSeries[];
  height: number;
  /** Label of point `i`, for the axis and the hover readout. */
  labelAt: (i: number) => string;
  format: (v: number) => string;
  label: string;
  area?: boolean;
  /** Extra marks in chart coordinates. */
  children?: (geo: LineGeometry) => ReactNode;
  /** Extra value the scale must include (a draggable level), with headroom around it. */
  include?: number | null;
}

export interface LineGeometry {
  x: (i: number) => number;
  y: (v: number) => number;
  /** Inverse of `y`. */
  valueAt: (py: number) => number;
  plotWidth: number;
  height: number;
}

const AXIS_W = 60;
const TOP = 12;
const BOTTOM = 22;

/** Lowest and highest value of all series, or null when there is none. */
export function valueRange(
  series: readonly (readonly (number | null)[])[],
): [number, number] | null {
  let lo = Infinity;
  let hi = -Infinity;
  for (const values of series)
    for (const v of values)
      if (v != null && Number.isFinite(v)) {
        lo = Math.min(lo, v);
        hi = Math.max(hi, v);
      }
  return lo <= hi ? [lo, hi] : null;
}

/** SVG path through the values; a gap (null) starts a new subpath. */
export function linePath(
  values: readonly (number | null)[],
  x: (i: number) => number,
  y: (v: number) => number,
): string {
  let d = '';
  let pen = false;
  values.forEach((v, i) => {
    if (v == null || !Number.isFinite(v)) {
      pen = false;
      return;
    }
    d += `${pen ? 'L' : 'M'}${+x(i).toFixed(1)} ${+y(v).toFixed(1)}`;
    pen = true;
  });
  return d;
}

/** Line chart drawn at its real width: right-hand scale, few date labels, hover readout. */
export function LineChart({
  series,
  height,
  labelAt,
  format,
  label,
  area = true,
  children,
  include,
}: LineChartProps) {
  const [ref, width] = useWidth();
  const [hover, setHover] = useState<number | null>(null);
  const n = series[0]?.values.length ?? 0;
  const base = valueRange([...series.map((s) => s.values), [include ?? null]]);
  const plotWidth = Math.max(0, width - AXIS_W);
  const ready = width > 0 && n > 1 && base !== null;

  let body: ReactNode = null;
  if (ready) {
    const pad = include != null ? (base[1] - base[0]) * 0.12 : 0;
    const lo = base[0] - pad;
    const span = base[1] + pad - lo || 1;
    const plotH = height - TOP - BOTTOM;
    const x = (i: number) => (i / (n - 1)) * plotWidth;
    const y = (v: number) => height - BOTTOM - ((v - lo) / span) * plotH;
    const valueAt = (py: number) => lo + ((height - BOTTOM - py) / plotH) * span;
    const ticks = [0, 1, 2, 3].map((k) => lo + (span * k) / 3);
    const labels = width < 420 ? 3 : 5;
    const first = series[0]!;
    const known = first.values.flatMap((v, i) => (v == null ? [] : [i]));
    body = (
      <svg
        width={width}
        height={height}
        viewBox={`0 0 ${width} ${height}`}
        role="img"
        aria-label={label}
      >
        {ticks.map((v) => (
          <g key={v}>
            <line className="sx-grid" x1={0} x2={plotWidth} y1={y(v)} y2={y(v)} />
            <text className="sx-axis" x={width} y={y(v) + 4} textAnchor="end">
              {format(v)}
            </text>
          </g>
        ))}
        {Array.from({ length: labels }, (_, k) => {
          const i = Math.round(((n - 1) * k) / labels);
          return (
            <text key={k} className="sx-axis" x={x(i)} y={height - 5}>
              {labelAt(i)}
            </text>
          );
        })}
        {area && known.length > 1 ? (
          <path
            className="sx-area"
            data-tone={first.tone ?? 'text'}
            d={`${linePath(
              first.values.slice(known[0], known.at(-1)! + 1).map((v, i, all) => {
                // Bridge gaps in the fill only; the line keeps them.
                let k = i;
                while (all[k] == null) k--;
                return all[k]!;
              }),
              (i) => x(i + known[0]!),
              y,
            )}L${x(known.at(-1)!)} ${height - BOTTOM}L${x(known[0]!)} ${height - BOTTOM}Z`}
          />
        ) : null}
        {[...series].reverse().map((s) => (
          <path
            key={s.name}
            className="sx-line"
            data-tone={s.tone ?? 'text'}
            d={linePath(s.values, x, y)}
          />
        ))}
        {children?.({ x, y, valueAt, plotWidth, height })}
        {hover !== null ? (
          <line className="sx-hair" x1={x(hover)} x2={x(hover)} y1={TOP} y2={height - BOTTOM} />
        ) : null}
      </svg>
    );
  }

  const onMove = (e: PointerEvent<HTMLDivElement>) => {
    if (!ready) return;
    const px = e.clientX - e.currentTarget.getBoundingClientRect().left;
    setHover(Math.max(0, Math.min(n - 1, Math.round((px / plotWidth) * (n - 1)))));
  };
  const at = hover !== null && hover < n ? hover : null;
  return (
    <div
      ref={ref}
      className="sx-chart"
      style={{ height }}
      onPointerMove={onMove}
      onPointerLeave={() => setHover(null)}
    >
      {body}
      {ready && at !== null ? (
        <div
          className="sx-tip"
          aria-hidden="true"
          style={{ left: Math.max(0, Math.min(width - 170, (at / (n - 1)) * plotWidth + 10)) }}
        >
          <b>{labelAt(at)}</b>
          {series.map((s) =>
            s.values[at] == null ? null : (
              <span key={s.name}>
                {s.name} <em>{format(s.values[at])}</em>
              </span>
            ),
          )}
        </div>
      ) : null}
    </div>
  );
}
