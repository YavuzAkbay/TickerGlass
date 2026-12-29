/** One condition: its name, range in words, distribution with two handles, and what is left. */
import { X } from 'lucide-react';
import { useId, useState, type CSSProperties, type ReactNode } from 'react';
import { useT } from '../../i18n';
import type { Histogram } from '../server/types';
import { SCALE, toPosition, toValue, type Bounds } from './conditions';

export interface Slider {
  histogram: Histogram;
  bounds: Bounds;
  /** `min`: the filter only has a lower bound. */
  handles: 'both' | 'min';
  integer?: boolean;
  format: (v: number) => string;
  onChange: (bounds: Bounds) => void;
}

export function ConditionCard({
  name,
  words,
  slider,
  left,
  universe,
  onRemove,
  editor,
  testId,
}: {
  name: string;
  words: string;
  slider?: Slider | undefined;
  left?: number | undefined;
  universe?: number | undefined;
  onRemove?: (() => void) | undefined;
  /** The full editor behind "More options". */
  editor?: ReactNode;
  testId?: string;
}) {
  const t = useT();
  const editorId = useId();
  const [open, setOpen] = useState(false);
  return (
    <section className="scr-card" aria-label={name} data-testid={testId ?? 'scr-card'}>
      <header>
        <b>{name}</b>
        <span className="scr-card-words" data-testid="scr-card-words">
          {words}
        </span>
      </header>
      {slider ? <RangeSlider name={name} {...slider} /> : null}
      <div className="scr-card-foot">
        {left !== undefined && universe ? (
          <span className="scr-card-left" data-testid="scr-card-left">
            {t('scx.left', { n: left })}
          </span>
        ) : null}
        <span className="sx-spacer" />
        {editor ? (
          <button
            type="button"
            className="scr-textbtn scr-card-act"
            aria-expanded={open}
            aria-controls={editorId}
            data-testid="scr-card-more"
            onClick={() => setOpen((o) => !o)}
          >
            {t('scx.more')}
          </button>
        ) : null}
        {onRemove ? (
          <button
            type="button"
            className="scr-textbtn scr-card-act scr-card-x"
            aria-label={t('scx.remove', { name })}
            title={t('scx.remove', { name })}
            onClick={onRemove}
          >
            <X size={14} aria-hidden="true" />
          </button>
        ) : null}
      </div>
      {open && editor ? (
        <div id={editorId} className="scr-card-editor">
          {editor}
        </div>
      ) : null}
    </section>
  );
}

function RangeSlider({
  name,
  histogram,
  bounds,
  handles,
  integer,
  format,
  onChange,
}: Slider & { name: string }) {
  const t = useT();
  // Rounded values may not map back to the position: keep the thumb where the user put it.
  const [held, setHeld] = useState<{ lo: number; hi: number; for: string } | null>(null);
  const key = `${bounds.lo}|${bounds.hi}`;
  const lo =
    held?.for === key ? held.lo : bounds.lo === null ? 0 : toPosition(histogram, bounds.lo);
  const hi =
    held?.for === key ? held.hi : bounds.hi === null ? SCALE : toPosition(histogram, bounds.hi);
  const max = Math.max(1, ...histogram.bins);

  const move = (side: 'lo' | 'hi', raw: number) => {
    const p = side === 'lo' ? Math.min(raw, hi - 10) : Math.max(raw, lo + 10);
    const end = side === 'lo' ? p <= 0 : p >= SCALE;
    const value = end ? null : toValue(histogram, p, integer);
    const next = { ...bounds, [side]: value };
    setHeld({ lo, hi, [side]: Math.max(0, Math.min(SCALE, p)), for: `${next.lo}|${next.hi}` });
    onChange(next);
  };

  const input = (side: 'lo' | 'hi', value: number, bound: number | null) => (
    <input
      type="range"
      min={0}
      max={SCALE}
      step={10}
      value={value}
      aria-label={t(side === 'lo' ? 'scx.minimum' : 'scx.maximum', { name })}
      aria-valuetext={bound === null ? t('scx.noBound') : format(bound)}
      data-testid={`scr-range-${side}`}
      onChange={(e) => move(side, Number(e.target.value))}
    />
  );

  return (
    <div className="scr-dist" style={{ '--lo': lo / SCALE, '--hi': hi / SCALE } as CSSProperties}>
      <div className="scr-dist-bars" aria-hidden="true">
        {histogram.bins.map((n, i) => {
          const mid = ((i + 0.5) / histogram.bins.length) * SCALE;
          return (
            <i
              key={i}
              className={mid >= lo && mid <= hi ? 'in' : undefined}
              style={{ height: `${(n / max) * 100}%` }}
            />
          );
        })}
      </div>
      {input('lo', lo, bounds.lo)}
      {handles === 'both' ? input('hi', hi, bounds.hi) : null}
    </div>
  );
}
