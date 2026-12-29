/** The settings of one indicator inside a rule: which of its lines, then its inputs. */
import type { IndicatorOperand } from '@tickerglass/backtest';
import { getIndicator, type InputValueMap } from '@tickerglass/indicators';
import { useId, useState } from 'react';
import { useT } from '../i18n';
import { useIndicatorStore } from '../indicators/store';
import type { IndicatorState } from '../indicators/model';
import { InputControl } from '../inspector/IndicatorSettings';
import { usableOutputs, withInput, withOutput } from './operands';

/** Inputs shown before "More settings": definitions list the ones that matter first. */
const FIRST = 3;

export function OperandSettings({
  operand,
  linesOnly,
  onChange,
}: {
  operand: IndicatorOperand;
  /** Marks cannot stand on the right of a comparison. */
  linesOnly: boolean;
  onChange: (op: IndicatorOperand) => void;
}) {
  const t = useT();
  const id = useId();
  const [more, setMore] = useState(false);
  const all = useIndicatorStore((s) => s.instances);
  const def = getIndicator(operand.type);
  if (!def) return null;
  const outputs = usableOutputs(def).filter((o) => !linesOnly || o.type === 'plot');
  const inputs = operand.inputs as InputValueMap;
  const fields = Object.entries(def.inputs).filter(([, d]) => d.kind !== 'color');
  // One left over is shown rather than hidden behind a button.
  const whole = more || fields.length <= FIRST + 1;
  const inst: IndicatorState = {
    id: operand.instanceId,
    type: operand.type,
    inputs,
    styles: {},
    visible: true,
    visibility: null,
    placement: 'auto',
  };
  return (
    <div className="bt-settings" role="group" aria-label={t('stx.settings', { name: def.name })}>
      {outputs.length > 1 ? (
        <label className="bt-set">
          <span>{t('stx.line')}</span>
          <select
            className="io-input"
            value={operand.outputId}
            onChange={(e) => onChange(withOutput(operand, e.target.value))}
          >
            {outputs.map((o) => (
              <option key={o.id} value={o.id}>
                {o.title || o.id}
              </option>
            ))}
          </select>
        </label>
      ) : null}
      {(whole ? fields : fields.slice(0, FIRST)).map(([key, d]) => (
        <div key={key} className="bt-set" data-kind={d.kind} title={d.tooltip}>
          {d.kind === 'bool' ? null : <label htmlFor={`${id}-${key}`}>{d.label}</label>}
          <InputControl
            id={`${id}-${key}`}
            def={d}
            value={inputs[key]}
            inst={inst}
            all={all}
            onChange={(v) => onChange(withInput(operand, key, v))}
          />
        </div>
      ))}
      {whole ? null : (
        <button type="button" className="bt-link" onClick={() => setMore(true)}>
          {t('stx.moreSettings')}
        </button>
      )}
    </div>
  );
}
