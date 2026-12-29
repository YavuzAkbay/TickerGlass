/** Up to three sliders for the numbers the rule turns on. */
import { getIndicator } from '@tickerglass/indicators';
import type { CSSProperties } from 'react';
import { useT } from '../i18n';
import { capital, operandName, type T } from './describe';
import type { Knob } from './ideas';

const RULE_LABEL = {
  longEntry: 'stx.buyWhen',
  longExit: 'stx.sellWhen',
  shortEntry: 'stx.shortWhen',
  shortExit: 'stx.coverWhen',
} as const;

function knobLabel(k: Knob, t: T): string {
  if (k.label === 'level') {
    const { operand, rule = 'longEntry', op = 'greater' } = k.of!;
    return `${t(RULE_LABEL[rule])} ${operandName(operand, t)} ${t(`stx.op.${op}`)}`;
  }
  if (k.label === 'length')
    return t('stx.knob.length', { name: getIndicator(k.of!.operand.type)?.shortName ?? '' });
  return capital(t(`stx.knob.${k.label}`));
}

export function Knobs({
  knobs,
  onChange,
}: {
  knobs: Knob[];
  onChange: (patch: ReturnType<Knob['apply']>) => void;
}) {
  const t = useT();
  return (
    <div className="bt-knobs">
      {knobs.map((k, i) => {
        const text =
          k.unit === 'bars'
            ? t('stx.knob.bars', { n: k.value })
            : k.unit === 'pct'
              ? k.label === 'stop' && !k.value
                ? t('stx.knob.off')
                : `${k.value}%`
              : String(k.value);
        const label = knobLabel(k, t);
        const at = ((k.value - k.min) / (k.max - k.min)) * 100;
        return (
          // By position: the value is part of `key`, and a drag must keep its slider.
          <label key={i} className="bt-knob">
            <span>
              {label}: <b className="sx-num">{text}</b>
            </span>
            <input
              type="range"
              className="sx-range"
              aria-label={label}
              aria-valuetext={text}
              min={k.min}
              max={k.max}
              step={k.step}
              value={k.value}
              style={{ '--at': `${Math.max(0, Math.min(100, at))}%` } as CSSProperties}
              onChange={(e) => onChange(k.apply(Number(e.target.value)))}
            />
          </label>
        );
      })}
    </div>
  );
}
