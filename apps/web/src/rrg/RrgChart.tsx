import { useT, type MessageKey } from '../i18n';
import { axisExtent, niceTicks, quadrantOf, type Quadrant, type RrgPoint } from './math';

const W = 560;
const H = 500;
const PAD = { l: 40, r: 14, t: 14, b: 34 };

export interface ChartSeries {
  symbol: string;
  color: string;
  points: readonly RrgPoint[];
  /** The head is the current, unfinished week. */
  partial?: boolean;
  /** Dash pattern of the tail (long lists). */
  dash?: string | undefined;
}

export const QUADRANT_LABEL: Record<Quadrant, MessageKey> = {
  leading: 'rrg.q.leading',
  weakening: 'rrg.q.weakening',
  lagging: 'rrg.q.lagging',
  improving: 'rrg.q.improving',
};

const day = (t: number): string => new Date(t * 1000).toISOString().slice(0, 10);

/**
 * The rotation plot: RS-Ratio on x, RS-Momentum on y, both centred on 100. Each series is a tail
 * of dots ending in a larger head with its ticker. Quadrant tints are neutral (relative strength,
 * not price direction); iris marks only the focused symbol.
 */
export function RrgChart({
  series,
  focus,
  onFocus,
  onOpen,
}: {
  series: readonly ChartSeries[];
  focus: string | null;
  onFocus: (symbol: string | null) => void;
  onOpen: (symbol: string) => void;
}) {
  const t = useT();
  const all = series.flatMap((s) => s.points);
  const ex = axisExtent(all.map((p) => p.ratio));
  const ey = axisExtent(all.map((p) => p.mom));
  const iw = W - PAD.l - PAD.r;
  const ih = H - PAD.t - PAD.b;
  const x = (v: number) => PAD.l + ((v - (100 - ex)) / (2 * ex)) * iw;
  const y = (v: number) => PAD.t + ((100 + ey - v) / (2 * ey)) * ih;
  const cx = x(100);
  const cy = y(100);
  const xt = niceTicks(ex);
  const yt = niceTicks(ey);

  const label = (q: Quadrant, px: number, py: number, anchor: 'start' | 'end') => (
    <text
      x={px}
      y={py}
      textAnchor={anchor}
      className="rrg-quad-label"
      data-testid={`rrg-quad-${q}`}
    >
      {t(QUADRANT_LABEL[q])}
    </text>
  );

  return (
    <svg
      className="rrg-svg"
      viewBox={`0 0 ${W} ${H}`}
      role="group"
      aria-label={t('rrg.chart')}
      data-testid="rrg-chart"
    >
      <rect x={cx} y={PAD.t} width={PAD.l + iw - cx} height={cy - PAD.t} className="rrg-tint-a" />
      <rect x={cx} y={cy} width={PAD.l + iw - cx} height={PAD.t + ih - cy} className="rrg-tint-b" />
      <rect x={PAD.l} y={cy} width={cx - PAD.l} height={PAD.t + ih - cy} className="rrg-tint-c" />
      <rect x={PAD.l} y={PAD.t} width={cx - PAD.l} height={cy - PAD.t} className="rrg-tint-b" />
      <rect x={PAD.l} y={PAD.t} width={iw} height={ih} className="rrg-frame" />
      {xt.values.map((v) => (
        <text key={`x${v}`} x={x(v)} y={H - 14} textAnchor="middle" className="rrg-tick">
          {v.toFixed(xt.decimals)}
        </text>
      ))}
      {yt.values.map((v) => (
        <text key={`y${v}`} x={PAD.l - 6} y={y(v) + 3} textAnchor="end" className="rrg-tick">
          {v.toFixed(yt.decimals)}
        </text>
      ))}
      <line x1={cx} x2={cx} y1={PAD.t} y2={PAD.t + ih} className="rrg-cross" />
      <line x1={PAD.l} x2={PAD.l + iw} y1={cy} y2={cy} className="rrg-cross" />
      {label('improving', PAD.l + 8, PAD.t + 16, 'start')}
      {label('leading', PAD.l + iw - 8, PAD.t + 16, 'end')}
      {label('lagging', PAD.l + 8, PAD.t + ih - 8, 'start')}
      {label('weakening', PAD.l + iw - 8, PAD.t + ih - 8, 'end')}
      <text x={PAD.l + iw / 2} y={H - 1} textAnchor="middle" className="rrg-axis">
        {t('rrg.ratio')}
      </text>
      <text
        transform={`translate(10 ${PAD.t + ih / 2}) rotate(-90)`}
        textAnchor="middle"
        className="rrg-axis rrg-axis-y"
      >
        {t('rrg.momentum')}
      </text>
      {series.map((s) => {
        const head = s.points[s.points.length - 1];
        if (!head) return null;
        const focused = focus === s.symbol;
        const dim = focus !== null && !focused;
        const stroke = focused ? 'var(--accent)' : s.color;
        const tip = (p: RrgPoint, isHead: boolean) =>
          t('rrg.tip', {
            symbol: s.symbol,
            ratio: p.ratio.toFixed(2),
            mom: p.mom.toFixed(2),
            quadrant: t(QUADRANT_LABEL[quadrantOf(p)]),
            date: isHead && s.partial ? t('rrg.weekToDate', { date: day(p.t) }) : day(p.t),
          });
        const first = s.points[0]!;
        const trail = t('rrg.trail', {
          n: s.points.length - 1,
          from: t(QUADRANT_LABEL[quadrantOf(first)]),
          to: t(QUADRANT_LABEL[quadrantOf(head)]),
        });
        return (
          <g
            key={s.symbol}
            className={`rrg-series${dim ? ' dim' : ''}`}
            data-testid={`rrg-series-${s.symbol}`}
          >
            <polyline
              points={s.points
                .map((p) => `${x(p.ratio).toFixed(1)},${y(p.mom).toFixed(1)}`)
                .join(' ')}
              fill="none"
              stroke={stroke}
              strokeWidth={focused ? 2 : 1.4}
              strokeLinejoin="round"
              strokeOpacity={0.75}
              strokeDasharray={s.dash}
            />
            {s.points.slice(0, -1).map((p) => (
              <circle key={p.t} cx={x(p.ratio)} cy={y(p.mom)} r={2.2} fill={s.color}>
                <title>{tip(p, false)}</title>
              </circle>
            ))}
            <g
              className="rrg-head"
              role="button"
              tabIndex={0}
              aria-label={t('rrg.open', { symbol: s.symbol })}
              data-testid={`rrg-head-${s.symbol}`}
              onClick={() => onOpen(s.symbol)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  onOpen(s.symbol);
                }
              }}
              onMouseEnter={() => onFocus(s.symbol)}
              onMouseLeave={() => onFocus(null)}
              onFocus={() => onFocus(s.symbol)}
              onBlur={() => onFocus(null)}
            >
              <circle
                cx={x(head.ratio)}
                cy={y(head.mom)}
                r={5.5}
                fill={s.color}
                stroke={stroke}
                strokeWidth={focused ? 2 : 1}
              />
              <text x={x(head.ratio) + 8} y={y(head.mom) + 3.5} className="rrg-head-label">
                {s.symbol}
              </text>
              <title>{tip(head, true)}</title>
              <desc>{trail}</desc>
            </g>
          </g>
        );
      })}
    </svg>
  );
}
