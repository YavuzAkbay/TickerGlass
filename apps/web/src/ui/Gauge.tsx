import type { ReactNode } from 'react';
import './section.css';

export interface GaugeDot {
  value: number;
  label: string;
}

interface GaugeProps {
  lo: number;
  hi: number;
  /** The reading (the lens); null draws an empty groove. */
  value: number | null;
  /** A reference on the same scale: a median, a target, a trigger. */
  mark?: number | null;
  /** Other values on the same scale (peers). */
  dots?: readonly GaugeDot[];
  /** `near` tints the lens: close to its trigger. Never up/down colours. */
  tone?: 'near';
  /** Captions under the ends. */
  ends?: readonly [ReactNode, ReactNode];
  /** Full reading for assistive technology. */
  label: string;
  className?: string;
}

/** Where `v` sits between `lo` and `hi`, in percent (clamped; the middle of an empty range). */
export function gaugePosition(v: number, lo: number, hi: number): number {
  if (!(hi > lo)) return 50;
  return Math.max(0, Math.min(100, ((v - lo) / (hi - lo)) * 100));
}

/**
 * The app's one reading instrument: a value on its own range. Used for multiples against their
 * past, prices against triggers, weights against targets and 52-week ranges. Read-only.
 */
export function Gauge({
  lo,
  hi,
  value,
  mark,
  dots = [],
  tone,
  ends,
  label,
  className,
}: GaugeProps) {
  const at = (v: number) => ({ left: `${gaugePosition(v, lo, hi)}%` });
  return (
    <div className={`sx-gauge${className ? ` ${className}` : ''}`}>
      <div className="sx-gauge-track" role="img" aria-label={label} data-tone={tone}>
        {dots.map((d) => (
          <i key={d.label} className="sx-gauge-dot" style={at(d.value)} title={d.label} />
        ))}
        {mark != null ? <i className="sx-gauge-mark" style={at(mark)} /> : null}
        {value != null ? <i className="sx-gauge-lens" style={at(value)} /> : null}
      </div>
      {ends ? (
        <div className="sx-gauge-ends" aria-hidden="true">
          <span>{ends[0]}</span>
          <span>{ends[1]}</span>
        </div>
      ) : null}
    </div>
  );
}
