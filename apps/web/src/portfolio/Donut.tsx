import type { Slice } from './allocation';

const R = 40;
const C = 2 * Math.PI * R;

/** Ring of slices, one arc each, in `colors` order. Purely decorative: the legend carries the data. */
export function Donut({
  slices,
  colors,
  children,
}: {
  slices: readonly Slice[];
  colors: readonly string[];
  children?: React.ReactNode;
}) {
  const starts = slices.map((_, i) => slices.slice(0, i).reduce((a, s) => a + s.weight, 0) * C);
  return (
    <div className="pf-donut">
      <svg viewBox="0 0 100 100" aria-hidden="true" focusable="false">
        <circle cx="50" cy="50" r={R} className="pf-donut-track" />
        {slices.map((s, i) => (
          <circle
            key={s.key}
            cx="50"
            cy="50"
            r={R}
            className="pf-donut-arc"
            stroke={colors[i] ?? 'var(--faint)'}
            strokeDasharray={`${Math.max(0, Math.max(0, s.weight) * C - (slices.length > 1 ? 0.6 : 0))} ${C}`}
            strokeDashoffset={-(starts[i] ?? 0)}
          />
        ))}
      </svg>
      {children ? <div className="pf-donut-center">{children}</div> : null}
    </div>
  );
}
