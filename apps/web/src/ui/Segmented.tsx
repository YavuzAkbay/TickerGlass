import './section.css';

interface SegmentedProps<T extends string> {
  options: readonly { value: T; label: string }[];
  value: T;
  onChange: (value: T) => void;
  label: string;
  testId?: string;
}

/** Compact pill switch for section headers and toolbars. */
export function Segmented<T extends string>({
  options,
  value,
  onChange,
  label,
  testId,
}: SegmentedProps<T>) {
  return (
    <div className="sx-seg" role="group" aria-label={label} data-testid={testId}>
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          aria-pressed={o.value === value}
          data-testid={testId ? `${testId}-${o.value}` : undefined}
          onClick={() => onChange(o.value)}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}
