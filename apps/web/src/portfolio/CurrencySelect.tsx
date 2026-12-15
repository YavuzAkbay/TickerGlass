import { currencyName, currencyOptions } from './currencies';

/** Currency picker: a closed list, so a mistyped code cannot be saved. */
export function CurrencySelect({
  id,
  value,
  onChange,
  invalid,
}: {
  id?: string;
  value: string;
  onChange: (code: string) => void;
  invalid?: boolean;
}) {
  const code = value.trim().toUpperCase();
  return (
    <select
      id={id}
      className="io-input pf-ccy"
      value={code}
      aria-invalid={invalid || undefined}
      onChange={(e) => onChange(e.target.value)}
    >
      {currencyOptions(code).map((c) => (
        <option key={c} value={c}>
          {c} · {currencyName(c)}
        </option>
      ))}
    </select>
  );
}
