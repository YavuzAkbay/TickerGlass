/** Everything a rule can read: which outputs of which indicators, and sensible first conditions. */
import type {
  CompareOp,
  ConstOperand,
  IndicatorOperand,
  Operand,
  RuleCondition,
} from '@tickerglass/backtest';
import {
  getIndicator,
  type AnyIndicatorDefinition,
  type InputValueMap,
} from '@tickerglass/indicators';
import type { MessageKey } from '../i18n';
import { ownOperand } from './compute';

export type AnyOperand = Operand | ConstOperand;

/** Outputs with one value per bar. Profiles and cones are drawings a rule cannot compare. */
export const usableOutputs = (def: AnyIndicatorDefinition) =>
  def.outputs.filter((o) => o.type === 'plot' || o.type === 'shape');

const outputOf = (op: IndicatorOperand) =>
  getIndicator(op.type)?.outputs.find((o) => o.id === op.outputId);

/** A mark that is there or not (a candle pattern), rather than a line. */
export const isMark = (op: AnyOperand): boolean =>
  op.kind === 'indicator' && outputOf(op)?.type === 'shape';

/** Past values are rewritten later, so a test knows more than a trader did. */
export const repaints = (op: IndicatorOperand): boolean => getIndicator(op.type)?.repaints === true;

export const operandOf = (def: AnyIndicatorDefinition, outputId?: string): IndicatorOperand => {
  const outputs = usableOutputs(def);
  const first = outputs.find((o) => o.type === 'plot') ?? outputs[0];
  return ownOperand(def.id, {}, outputId ?? first?.id ?? '');
};

export const withInput = (
  op: IndicatorOperand,
  key: string,
  value: InputValueMap[string],
): IndicatorOperand =>
  ownOperand(op.type, { ...(op.inputs as InputValueMap), [key]: value }, op.outputId);

export const withOutput = (op: IndicatorOperand, outputId: string): IndicatorOperand =>
  ownOperand(op.type, op.inputs as InputValueMap, outputId);

const compare = (left: Operand, op: CompareOp, right: AnyOperand): RuleCondition => ({
  kind: 'compare',
  left,
  op,
  right,
});
const value = (v: number): ConstOperand => ({ kind: 'value', value: v });
const close: Operand = { kind: 'price', field: 'close' };

/** A first condition that makes sense for what was picked; every part can be changed. */
export function firstCondition(op: Operand): RuleCondition {
  if (op.kind === 'price') return compare(op, 'greater', ownOperand('sma', { length: 50 }, 'ma'));
  if (isMark(op)) return { kind: 'signal', left: op };
  const def = getIndicator(op.type);
  if (!def) return compare(op, 'greater', value(0));
  if (def.scaleRange) {
    const { min, max } = def.scaleRange;
    return compare(op, 'greater', value((min + max) / 2));
  }
  if (op.outputId !== 'signal' && def.outputs.some((o) => o.id === 'signal' && o.type === 'plot'))
    return compare(op, 'greater', withOutput(op, 'signal'));
  // Lines over the price are read against the price.
  if (def.overlay && (def.format ?? 'inherit') === 'inherit') return compare(close, 'greater', op);
  return compare(op, 'greater', value(0));
}

/** `c` reading `left` instead, keeping what still makes sense. */
export function withLeft(c: RuleCondition, left: Operand): RuleCondition {
  if (left.kind === 'indicator' && isMark(left)) return { kind: 'signal', left };
  if (c.kind === 'signal') return compareFrom(left);
  const sameKind =
    c.left.kind === 'indicator' && left.kind === 'indicator' && c.left.type === left.type;
  // A level chosen for another scale means nothing here.
  if (!sameKind && c.kind === 'compare' && c.right.kind === 'value') return compareFrom(left);
  return { ...c, left };
}

/** Like `firstCondition`, but `left` stays on the left. */
function compareFrom(left: Operand): RuleCondition {
  const c = firstCondition(left);
  return c.kind === 'compare' && c.left === close && left !== close
    ? compare(left, 'less', close)
    : c;
}

export interface ReadyCondition {
  id: string;
  label: MessageKey;
  /** Second line, for names that need explaining. */
  what?: MessageKey;
  make: () => RuleCondition;
}

const sma = (length: number) => ownOperand('sma', { length }, 'ma');
const rsi = () => ownOperand('rsi', { length: 14 }, 'rsi');

/** Conditions people know by name. */
export const READY: readonly ReadyCondition[] = [
  {
    id: 'golden',
    label: 'stx.ready.golden',
    what: 'stx.ready.goldenWhat',
    make: () => compare(sma(50), 'crossingUp', sma(200)),
  },
  {
    id: 'afterGolden',
    label: 'stx.ready.afterGolden',
    what: 'stx.ready.afterGoldenWhat',
    make: () => compare(sma(50), 'greater', sma(200)),
  },
  {
    id: 'death',
    label: 'stx.ready.death',
    what: 'stx.ready.deathWhat',
    make: () => compare(sma(50), 'crossingDown', sma(200)),
  },
  { id: 'rsiHigh', label: 'stx.ready.rsiHigh', make: () => compare(rsi(), 'greater', value(60)) },
  { id: 'rsiLow', label: 'stx.ready.rsiLow', make: () => compare(rsi(), 'less', value(30)) },
  { id: 'above', label: 'stx.ready.above', make: () => compare(close, 'greater', sma(200)) },
  {
    id: 'macd',
    label: 'stx.ready.macd',
    make: () =>
      compare(ownOperand('macd', {}, 'macd'), 'crossingUp', ownOperand('macd', {}, 'signal')),
  },
  {
    id: 'volume',
    label: 'stx.ready.volume',
    make: () =>
      compare(ownOperand('volume', {}, 'volume'), 'greater', ownOperand('volume', {}, 'ma')),
  },
  {
    id: 'rise',
    label: 'stx.ready.rise',
    make: () => ({ kind: 'moving', left: close, op: 'movingUpPercent', amount: 5, bars: 10 }),
  },
];
