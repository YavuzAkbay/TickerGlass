import './section.css';

/** A bar growing right (gain) or left (loss) from a centre line; `max` fills half the track. */
export function DivergingBar({ value, max }: { value: number; max: number }) {
  const width = `${max > 0 ? Math.min(Math.abs(value) / max, 1) * 50 : 0}%`;
  return (
    <span className="sx-div" aria-hidden="true">
      <i
        className={value >= 0 ? 'up' : 'down'}
        style={value >= 0 ? { left: '50%', width } : { right: '50%', width }}
      />
    </span>
  );
}
