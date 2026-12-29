/** "Change the rules": every condition as a short sentence of controls. */
import {
  COMPARE_OPS,
  MAX_CONDITIONS,
  MOVE_OPS,
  type CompareOp,
  type MovingOp,
  type Operand,
  type Rule,
  type RuleCondition,
  type RuleKey,
  type Strategy,
} from '@tickerglass/backtest';
import { getIndicator } from '@tickerglass/indicators';
import { ChevronDown, Plus, SlidersHorizontal, X } from 'lucide-react';
import { useRef, useState } from 'react';
import { useT } from '../i18n';
import { capital, operandName } from './describe';
import { NumField } from './NumField';
import { OperandPicker } from './OperandPicker';
import { OperandSettings } from './OperandSettings';
import { firstCondition, isMark, usableOutputs, withLeft, type AnyOperand } from './operands';
import type { Picked, PickOptions } from './pickList';

/** One side of a comparison: its name opens the picker, the sliders its settings. */
function OperandField({
  value,
  label,
  mode,
  onChange,
}: {
  value: AnyOperand;
  label: string;
  mode: PickOptions['mode'];
  onChange: (op: AnyOperand) => void;
}) {
  const t = useT();
  const [anchor, setAnchor] = useState<HTMLButtonElement | null>(null);
  const [picking, setPicking] = useState(false);
  const [open, setOpen] = useState(false);
  const def = value.kind === 'indicator' ? getIndicator(value.type) : undefined;
  const name =
    value.kind === 'value'
      ? t('stx.number')
      : capital(operandName(value, t).replace(/^(the|its) /, ''));
  const adjustable = def && (usableOutputs(def).length > 1 || Object.keys(def.inputs).length > 0);
  return (
    <>
      <div className="bt-operand">
        <button
          ref={setAnchor}
          type="button"
          className="io-input bt-choice"
          aria-label={`${label}: ${name}`}
          aria-haspopup="dialog"
          aria-expanded={picking}
          title={name}
          onClick={() => setPicking((o) => !o)}
        >
          <span>{name}</span>
          <ChevronDown size={14} aria-hidden="true" />
        </button>
        {adjustable ? (
          <button
            type="button"
            className="io-icon-btn bt-tune"
            aria-label={t('stx.settings', { name })}
            aria-expanded={open}
            onClick={() => setOpen((o) => !o)}
          >
            <SlidersHorizontal size={14} />
          </button>
        ) : null}
        {value.kind === 'value' ? (
          <NumField
            label={t('stx.number')}
            value={value.value}
            onChange={(v) => onChange({ kind: 'value', value: v })}
          />
        ) : null}
      </div>
      {open && adjustable && value.kind === 'indicator' ? (
        <OperandSettings operand={value} linesOnly={mode === 'right'} onChange={onChange} />
      ) : null}
      <OperandPicker
        anchor={anchor}
        open={picking}
        onClose={() => setPicking(false)}
        mode={mode}
        onPick={(picked) => 'operand' in picked && onChange(picked.operand)}
      />
    </>
  );
}

function ConditionRow({
  cond,
  onChange,
  onRemove,
}: {
  cond: RuleCondition;
  onChange: (c: RuleCondition) => void;
  onRemove: () => void;
}) {
  const t = useT();
  const changeOp = (v: string) => {
    const left = cond.left;
    if ((MOVE_OPS as readonly string[]).includes(v))
      onChange({
        kind: 'moving',
        left,
        op: v as MovingOp,
        amount: cond.kind === 'moving' ? cond.amount : 1,
        bars: cond.kind === 'moving' ? cond.bars : 1,
      });
    else
      onChange({
        kind: 'compare',
        left,
        op: v as CompareOp,
        right: cond.kind === 'compare' ? cond.right : { kind: 'value', value: 0 },
      });
  };
  return (
    <div className="bt-cond">
      <button
        type="button"
        className="io-icon-btn bt-remove"
        aria-label={t('stx.remove')}
        onClick={onRemove}
      >
        <X size={14} />
      </button>
      <OperandField
        label={t('stx.what')}
        mode="left"
        value={cond.left}
        onChange={(op) => op.kind !== 'value' && onChange(withLeft(cond, op))}
      />
      {cond.kind === 'signal' && isMark(cond.left) ? (
        <span className="sx-hint">{t('stx.op.signal')}</span>
      ) : (
        <div className="bt-cond-line">
          <select
            className="io-input bt-select"
            aria-label={t('stx.how')}
            value={cond.kind === 'signal' ? 'signal' : cond.op}
            onChange={(e) => changeOp(e.target.value)}
          >
            {cond.kind === 'signal' ? <option value="signal">{t('stx.op.signal')}</option> : null}
            {[...COMPARE_OPS, ...MOVE_OPS].map((op) => (
              <option key={op} value={op}>
                {t(`stx.op.${op}`)}
              </option>
            ))}
          </select>
          {cond.kind === 'moving' ? (
            <NumField
              label={t('stx.amount')}
              value={cond.amount}
              min={0}
              onChange={(amount) => onChange({ ...cond, amount })}
            />
          ) : null}
        </div>
      )}
      {cond.kind === 'moving' ? (
        <div className="bt-cond-line">
          <span className="sx-hint">{t('stx.within')}</span>
          <NumField
            label={t('stx.bars')}
            value={cond.bars}
            min={1}
            max={5000}
            onChange={(bars) => onChange({ ...cond, bars: Math.floor(bars) })}
          />
          <span className="sx-hint">{t('stx.barsUnit')}</span>
        </div>
      ) : null}
      {cond.kind === 'compare' ? (
        <OperandField
          label={t('stx.against')}
          mode="right"
          value={cond.right}
          onChange={(right) => onChange({ ...cond, right })}
        />
      ) : null}
    </div>
  );
}

const conditionOf = (picked: Picked): RuleCondition =>
  'condition' in picked ? picked.condition : firstCondition(picked.operand as Operand);

function RuleEditor({
  title,
  never,
  rule,
  onChange,
}: {
  title: string;
  never: string;
  rule: Rule;
  onChange: (r: Rule) => void;
}) {
  const t = useT();
  const [anchor, setAnchor] = useState<HTMLButtonElement | null>(null);
  const [adding, setAdding] = useState(false);
  const { conditions, match } = rule;
  return (
    <section className="bt-rule" aria-label={title}>
      <h3 className="bt-group">{title}</h3>
      {conditions.length > 1 ? (
        <select
          className="io-input bt-select bt-match"
          aria-label={t('stx.match')}
          value={match}
          onChange={(e) => onChange({ ...rule, match: e.target.value as Rule['match'] })}
        >
          <option value="all">{t('stx.match.all')}</option>
          <option value="any">{t('stx.match.any')}</option>
        </select>
      ) : null}
      {conditions.length ? (
        <ul className="bt-conds">
          {conditions.map((c, i) => (
            <li key={i}>
              {i > 0 ? (
                <p className="bt-join">{t(match === 'all' ? 'stx.say.and' : 'stx.say.or')}</p>
              ) : null}
              <ConditionRow
                cond={c}
                onChange={(next) =>
                  onChange({ ...rule, conditions: conditions.map((x, j) => (j === i ? next : x)) })
                }
                onRemove={() =>
                  onChange({ ...rule, conditions: conditions.filter((_, j) => j !== i) })
                }
              />
            </li>
          ))}
        </ul>
      ) : (
        <p className="sx-hint bt-never">{never}</p>
      )}
      <button
        ref={setAnchor}
        type="button"
        className="bt-link"
        aria-haspopup="dialog"
        aria-expanded={adding}
        disabled={conditions.length >= MAX_CONDITIONS}
        onClick={() => setAdding((o) => !o)}
      >
        <Plus size={14} /> {t('stx.add')}
      </button>
      <OperandPicker
        anchor={anchor}
        open={adding}
        onClose={() => setAdding(false)}
        mode="condition"
        onPick={(picked) => onChange({ ...rule, conditions: [...conditions, conditionOf(picked)] })}
      />
    </section>
  );
}

const LONG = [
  ['longEntry', 'stx.buyWhen', 'stx.never.buy'],
  ['longExit', 'stx.sellWhen', 'stx.never.sell'],
] as const;
const SHORT = [
  ['shortEntry', 'stx.shortWhen', 'stx.never.short'],
  ['shortExit', 'stx.coverWhen', 'stx.never.cover'],
] as const;

export function Rules({
  strategy,
  onChange,
}: {
  strategy: Strategy;
  onChange: (patch: Partial<Pick<Strategy, RuleKey>>) => void;
}) {
  const t = useT();
  const hasShort = SHORT.some(([key]) => strategy[key].conditions.length);
  const [wanted, setWanted] = useState(false);
  const shorts = wanted || hasShort;
  // Switching short selling off removes its rules; keep them to bring back.
  const stash = useRef<Pick<Strategy, 'shortEntry' | 'shortExit'> | null>(null);
  const toggle = (on: boolean) => {
    setWanted(on);
    if (on) {
      if (stash.current) onChange(stash.current);
      return;
    }
    const { shortEntry, shortExit } = strategy;
    stash.current = { shortEntry, shortExit };
    onChange({
      shortEntry: { ...shortEntry, conditions: [] },
      shortExit: { ...shortExit, conditions: [] },
    });
  };
  const editor = ([key, title, never]: (typeof LONG | typeof SHORT)[number]) => (
    <RuleEditor
      key={key}
      title={t(title)}
      never={t(never)}
      rule={strategy[key]}
      onChange={(rule) => onChange({ [key]: rule })}
    />
  );
  return (
    <>
      {LONG.map(editor)}
      <label className="sx-row bt-shorts">
        <span>{t('stx.shorts')}</span>
        <input
          type="checkbox"
          role="switch"
          className="io-switch"
          checked={shorts}
          onChange={(e) => toggle(e.target.checked)}
        />
      </label>
      {shorts ? SHORT.map(editor) : null}
    </>
  );
}
