/** Small inputs of the builder. */
/** Numeric field that commits on blur or Enter (so typing "1." is not rewritten). */
export function NumField({
  value,
  onCommit,
  label,
  step = 1,
  min = 0,
  testId,
  className = 'opt-sb-num',
}: {
  /** Null shows an empty field (no value yet). */
  value: number | null;
  onCommit: (v: number) => void;
  label: string;
  step?: number;
  min?: number;
  testId: string;
  className?: string;
}) {
  const commit = (el: HTMLInputElement) => {
    const v = Number(el.value);
    if (el.value !== '' && Number.isFinite(v) && v >= min && v !== value) onCommit(v);
    else el.value = value === null ? '' : String(value);
  };
  return (
    <input
      key={value ?? ''}
      type="number"
      className={`io-input ${className}`}
      aria-label={label}
      title={label}
      data-testid={testId}
      defaultValue={value ?? ''}
      step={step}
      min={min}
      onBlur={(e) => commit(e.currentTarget)}
      onKeyDown={(e) => {
        if (e.key === 'Enter') commit(e.currentTarget);
      }}
    />
  );
}
