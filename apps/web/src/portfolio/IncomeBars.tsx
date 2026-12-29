import { useId, useState } from 'react';
import { useWidth } from '../ui/useWidth';

export interface IncomeBar {
  key: string;
  /** Tooltip label ("Mar 2026" or "2026"). */
  label: string;
  received: number;
  /** Estimated, drawn hatched on top of `received`. */
  forecast: number;
  /** Axis label under the bar (a year at January, a short month now and then), if any. */
  tick: string | null;
  /** The tick is a year: drawn stronger. */
  major: boolean;
  /** The current period; the divider between received and forecast sits after it. */
  current: boolean;
}

const AXIS = 20;
const TOP = 18;
const GAP = 2;

/**
 * Income bars (oldest left): received solid, forecast hatched, a dashed divider after the current
 * period and the maximum as a gridline. Hover a bar for its period. The figures are also in a
 * visually hidden table, left out (with the amounts in the name) when `hideAmounts` is set.
 */
export function IncomeBars({
  bars,
  label,
  format,
  maxLabel,
  hideAmounts,
  receivedLabel,
  forecastLabel,
  periodLabel,
}: {
  bars: readonly IncomeBar[];
  /** Summary read as the image's name. */
  label: string;
  format: (v: number) => string;
  /** Compact format of the largest bar, written on the top gridline. */
  maxLabel: string;
  hideAmounts: boolean;
  receivedLabel: string;
  forecastLabel: string;
  periodLabel: string;
}) {
  const id = useId();
  const [measure, width] = useWidth();
  // Drawn at its real width, so the lettering keeps its size. 300 until measured.
  const W = width || 300;
  const H = W > 600 ? 180 : 120;
  const [hover, setHover] = useState<number | null>(null);
  const max = Math.max(0, ...bars.map((b) => b.received + b.forecast));
  const bw = bars.length ? (W - GAP * (bars.length - 1)) / bars.length : 0;
  const y = (v: number) => TOP + (max > 0 ? (1 - v / max) * (H - TOP) : H - TOP);
  const cur = hover === null ? null : (bars[hover] ?? null);
  const nowAt = bars.findIndex((b) => b.current);
  const divider = nowAt >= 0 && nowAt < bars.length - 1 ? (nowAt + 1) * (bw + GAP) - GAP / 2 : null;
  return (
    <div ref={measure} className="pf-inc-chart io-enter">
      <svg
        className="pf-inc-svg"
        viewBox={`0 0 ${W} ${H + AXIS}`}
        role="img"
        aria-label={label}
        onMouseLeave={() => setHover(null)}
      >
        <defs>
          <pattern
            id={id}
            width="4"
            height="4"
            patternUnits="userSpaceOnUse"
            patternTransform="rotate(45)"
          >
            <rect width="4" height="4" fill="currentColor" opacity="0.18" />
            <rect width="2" height="4" fill="currentColor" opacity="0.7" />
          </pattern>
        </defs>
        <g className="pf-money">
          {max > 0 ? (
            <>
              <line x1="0" x2={W} y1={TOP} y2={TOP} className="pf-inc-grid" />
              <text x="0" y={TOP - 5} className="pf-inc-axis">
                {maxLabel}
              </text>
            </>
          ) : null}
          {bars.map((b, i) => {
            const x = i * (bw + GAP);
            const yr = y(b.received);
            const yf = y(b.received + b.forecast);
            const dim = hover !== null && hover !== i;
            return (
              <g key={b.key} onMouseEnter={() => setHover(i)}>
                <rect x={x - GAP / 2} y={0} width={bw + GAP} height={H} fill="transparent" />
                {b.received > 0 ? (
                  <rect
                    x={x}
                    y={yr}
                    width={bw}
                    height={Math.max(1.5, H - yr)}
                    rx={1}
                    fill="currentColor"
                    opacity={dim ? 0.45 : 0.85}
                  />
                ) : null}
                {b.forecast > 0 ? (
                  <rect
                    x={x}
                    y={yf}
                    width={bw}
                    height={Math.max(1.5, yr - yf)}
                    rx={1}
                    fill={`url(#${id})`}
                    opacity={dim ? 0.5 : 1}
                  />
                ) : null}
              </g>
            );
          })}
        </g>
        <line x1="0" x2={W} y1={H + 0.5} y2={H + 0.5} stroke="var(--border)" />
        {divider !== null ? (
          <line x1={divider} x2={divider} y1={TOP} y2={H} className="pf-inc-now" />
        ) : null}
        {bars.map((b, i) =>
          b.tick ? (
            <text
              key={b.key}
              x={i * (bw + GAP) + bw / 2}
              y={H + AXIS - 4}
              textAnchor={i === 0 ? 'start' : i === bars.length - 1 ? 'end' : 'middle'}
              className={b.major ? 'pf-inc-axis pf-inc-axis-major' : 'pf-inc-axis'}
            >
              {b.tick}
            </text>
          ) : null,
        )}
      </svg>
      <div className="pf-inc-tip" aria-hidden="true">
        {cur ? (
          <>
            <span>{cur.label}</span>
            <span className="pf-money">
              {cur.received > 0 ? `${format(cur.received)} ${receivedLabel}` : null}
              {cur.received > 0 && cur.forecast > 0 ? ' · ' : null}
              {cur.forecast > 0 ? `${format(cur.forecast)} ${forecastLabel}` : null}
              {cur.received <= 0 && cur.forecast <= 0 ? '–' : null}
            </span>
          </>
        ) : (
          <span className="pf-inc-legend">
            <i className="pf-inc-key" /> {receivedLabel}
            <i className="pf-inc-key pf-inc-key-fc" /> {forecastLabel}
          </span>
        )}
      </div>
      {hideAmounts ? null : (
        <table className="sr-only">
          <caption>{label}</caption>
          <thead>
            <tr>
              <th scope="col">{periodLabel}</th>
              <th scope="col">{receivedLabel}</th>
              <th scope="col">{forecastLabel}</th>
            </tr>
          </thead>
          <tbody>
            {bars
              .filter((b) => b.received > 0 || b.forecast > 0)
              .map((b) => (
                <tr key={b.key}>
                  <th scope="row">{b.label}</th>
                  <td>{format(b.received)}</td>
                  <td>{format(b.forecast)}</td>
                </tr>
              ))}
          </tbody>
        </table>
      )}
    </div>
  );
}
