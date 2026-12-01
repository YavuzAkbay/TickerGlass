import { isNum } from '../sidebar/format';

const W = 84;
const H = 22;
const GAP = 2;

/**
 * One bar per period (oldest left) from the zero line, scaled to the series; periods without a
 * value leave a gap. Neutral colour: a multiple going up is not good or bad by itself.
 */
export function MetricSpark({
  values,
  label,
}: {
  values: readonly (number | null)[];
  label: string;
}) {
  const finite = values.filter(isNum);
  if (finite.length === 0) return <span className="fv-spark-empty" aria-hidden="true" />;
  const lo = Math.min(0, ...finite);
  const hi = Math.max(0, ...finite);
  const span = hi - lo || 1;
  const bw = (W - GAP * (values.length - 1)) / values.length;
  const y = (v: number) => ((hi - v) / span) * (H - 2) + 1;
  return (
    <svg
      className="fv-spark"
      width={W}
      height={H}
      viewBox={`0 0 ${W} ${H}`}
      role="img"
      aria-label={label}
    >
      {values.map((v, i) => {
        if (!isNum(v)) return null;
        const top = Math.min(y(v), y(0));
        const h = Math.max(1.5, Math.abs(y(v) - y(0)));
        return (
          <rect
            key={i}
            x={i * (bw + GAP)}
            y={top}
            width={bw}
            height={h}
            rx={1}
            fill="currentColor"
            opacity={i === values.length - 1 ? 1 : 0.55}
          />
        );
      })}
    </svg>
  );
}
