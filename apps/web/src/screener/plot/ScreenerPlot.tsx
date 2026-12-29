/** Scatter view: two fields as axes, bubble area by market cap, colour by today's change. */
import { useMemo, type KeyboardEvent } from 'react';
import { useT } from '../../i18n';
import { useWidth } from '../../ui/useWidth';
import { axisOf, fraction, placeLabels, valueAt, type Axis } from './plot';

export interface PlotPoint {
  symbol: string;
  name: string;
  x: number;
  y: number;
  /** Bubble weight (market cap); null draws the smallest bubble. */
  size: number | null;
  change: number | null;
}

export interface PlotAxisDef {
  label: string;
  format: (v: number) => string;
}

const PAD = { top: 12, right: 16, bottom: 30, left: 60 };
const TICKS = [0, 0.25, 0.5, 0.75, 1];

export function ScreenerPlot({
  points,
  x,
  y,
  total,
  focus,
  onFocus,
  onOpen,
  loading,
}: {
  points: PlotPoint[];
  x: PlotAxisDef;
  y: PlotAxisDef;
  /** Matches, which may be more than the dots drawn. */
  total: number;
  focus: string | null;
  onFocus: (symbol: string | null) => void;
  onOpen: (symbol: string) => void;
  loading?: boolean;
}) {
  const t = useT();
  const [ref, width] = useWidth();
  const height = Math.round(Math.max(260, Math.min(560, width * 0.62)));
  const ax: Axis = useMemo(() => axisOf(points.map((p) => p.x)), [points]);
  const ay: Axis = useMemo(() => axisOf(points.map((p) => p.y)), [points]);
  const inner = Math.max(1, width - PAD.left - PAD.right);
  const tall = height - PAD.top - PAD.bottom;
  const px = (f: number) => PAD.left + f * inner;
  const py = (f: number) => PAD.top + (1 - f) * tall;

  const maxSize = Math.max(1, ...points.map((p) => p.size ?? 0));
  // Large first, so small bubbles stay on top and clickable.
  const dots = [...points]
    .sort((a, b) => (b.size ?? 0) - (a.size ?? 0))
    .map((p) => ({
      ...p,
      cx: px(fraction(ax, p.x)),
      cy: py(fraction(ay, p.y)),
      r: 4 + 13 * Math.sqrt(Math.max(0, p.size ?? 0) / maxSize),
    }));
  const focused = dots.find((d) => d.symbol === focus);
  const labels = placeLabels(
    (focused ? [focused, ...dots.filter((d) => d !== focused)] : dots).map((d) => ({
      symbol: d.symbol,
      x: d.cx,
      y: d.cy,
      r: d.r,
    })),
    width,
  );

  const onKeyDown = (e: KeyboardEvent) => {
    const step =
      e.key === 'ArrowRight' || e.key === 'ArrowDown'
        ? 1
        : e.key === 'ArrowLeft' || e.key === 'ArrowUp'
          ? -1
          : 0;
    if (step) {
      e.preventDefault();
      const order = [...points].sort((a, b) => a.x - b.x);
      const i = order.findIndex((p) => p.symbol === focus);
      const next = order[i < 0 ? 0 : (i + step + order.length) % order.length];
      if (next) onFocus(next.symbol);
    } else if (e.key === 'Enter' && focused) {
      e.preventDefault();
      onOpen(focused.symbol);
    }
  };

  return (
    <div className="scr-plot" data-testid="scr-plot">
      <p className="sx-hint">{t('scx.plotHint', { x: x.label, y: y.label })}</p>
      {/* Measured without the pane's padding. */}
      <div ref={ref} />
      {points.length === 0 ? (
        <p className="scr-plot-empty" role="status">
          {t(loading ? 'scx.plotLoading' : 'scx.plotEmpty')}
        </p>
      ) : width ? (
        <svg
          width={width}
          height={height}
          role="group"
          tabIndex={0}
          aria-label={t('scx.plotLabel', {
            x: x.label,
            y: y.label,
            focus: focused
              ? `${focused.symbol}, ${x.format(focused.x)}, ${y.format(focused.y)}`
              : '',
          })}
          onKeyDown={onKeyDown}
        >
          {TICKS.map((f) => (
            <g key={f}>
              <line className="sx-grid" x1={px(f)} x2={px(f)} y1={PAD.top} y2={PAD.top + tall} />
              <text
                className="sx-axis"
                x={px(f)}
                y={height - 10}
                textAnchor={f === 0 ? 'start' : f === 1 ? 'end' : 'middle'}
              >
                {x.format(valueAt(ax, f))}
              </text>
              <line className="sx-grid" x1={PAD.left} x2={PAD.left + inner} y1={py(f)} y2={py(f)} />
              <text className="sx-axis" x={PAD.left - 8} y={py(f) + 4} textAnchor="end">
                {y.format(valueAt(ay, f))}
              </text>
            </g>
          ))}
          {dots.map((d) => (
            <circle
              key={d.symbol}
              cx={d.cx}
              cy={d.cy}
              r={d.r}
              className={`scr-dot ${d.change === null || d.change === 0 ? '' : d.change > 0 ? 'up' : 'down'}${d.symbol === focus ? ' on' : ''}`}
              data-testid={`scr-dot-${d.symbol}`}
              onClick={() => onFocus(d.symbol)}
              onDoubleClick={() => onOpen(d.symbol)}
            >
              <title>{`${d.symbol} ${d.name}\n${x.label} ${x.format(d.x)}\n${y.label} ${y.format(d.y)}`}</title>
            </circle>
          ))}
          {labels.map((l) => (
            <text
              key={l.symbol}
              className="scr-dot-label"
              x={l.x}
              y={l.y}
              textAnchor={l.anchor}
              aria-hidden="true"
            >
              {l.symbol}
            </text>
          ))}
        </svg>
      ) : null}
      {total > points.length && points.length ? (
        <p className="sx-hint">{t('scx.plotCapped', { n: points.length, total })}</p>
      ) : null}
    </div>
  );
}
