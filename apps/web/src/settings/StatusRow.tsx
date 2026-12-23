import type { ReactNode } from 'react';

/** One "label … value" line of Settings → Server. `num`: the value is a figure or a path. */
export function StatusRow({
  label,
  value,
  num,
}: {
  label: string;
  value: ReactNode;
  num?: boolean;
}) {
  return (
    <div className="srv-row">
      <span className="srv-label">{label}</span>
      <span className={`srv-value${num ? ' rs-num' : ''}`}>{value}</span>
    </div>
  );
}
