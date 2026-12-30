/** Ready-made ideas for a first strategy, and the few numbers worth turning on any strategy. */
import {
  DEFAULT_SETTINGS,
  RULE_KEYS,
  type CompareOp,
  type ConstOperand,
  type IndicatorOperand,
  type Operand,
  type Rule,
  type RuleCondition,
  type RuleKey,
  type Strategy,
  type StrategySettings,
} from '@tickerglass/backtest';
import { getIndicator, type InputValueMap } from '@tickerglass/indicators';
import type { MessageKey } from '../i18n';
import { canCompute, ownOperand } from './compute';
import { stableJson } from './stableJson';

const AVERAGES = new Set(['sma', 'ema']);

const close: Operand = { kind: 'price', field: 'close' };
const value = (v: number): ConstOperand => ({ kind: 'value', value: v });
const when = (...conditions: RuleCondition[]): Rule => ({ match: 'all', conditions });
const none = (): Rule => ({ match: 'all', conditions: [] });
const compare = (
  left: Operand,
  op: 'crossingUp' | 'crossingDown' | 'greater' | 'less',
  right: Operand | ConstOperand,
): RuleCondition => ({ kind: 'compare', left, op, right });
const move = (op: 'movingUpPercent' | 'movingDownPercent'): RuleCondition => ({
  kind: 'moving',
  left: close,
  op,
  amount: 5,
  bars: 10,
});

const sma = (length: number) => ownOperand('sma', { length }, 'ma');
const rsi = () => ownOperand('rsi', { length: 14 }, 'rsi');

export interface Idea {
  id: string;
  name: MessageKey;
  what: MessageKey;
  /** A schematic price path, y from 0 (bottom) to 10. */
  spark: number[];
  rules: () => { longEntry: Rule; longExit: Rule; stopLossPct?: number };
}

export const IDEAS: readonly Idea[] = [
  {
    id: 'trend',
    name: 'stx.idea.trend',
    what: 'stx.idea.trendWhat',
    spark: [2, 1, 2, 4, 3, 6, 7, 9],
    rules: () => ({
      longEntry: when(compare(sma(20), 'crossingUp', sma(50))),
      longExit: when(compare(sma(20), 'crossingDown', sma(50))),
    }),
  },
  {
    id: 'dip',
    name: 'stx.idea.dip',
    what: 'stx.idea.dipWhat',
    spark: [7, 8, 5, 1, 2, 5, 7, 8],
    rules: () => ({
      longEntry: when(compare(rsi(), 'less', value(30))),
      longExit: when(compare(rsi(), 'greater', value(70))),
    }),
  },
  {
    id: 'breakout',
    name: 'stx.idea.breakout',
    what: 'stx.idea.breakoutWhat',
    spark: [4, 5, 4, 5, 4, 5, 8, 10],
    rules: () => ({
      longEntry: when(compare(close, 'crossingUp', ownOperand('bollinger', {}, 'upper'))),
      longExit: when(compare(close, 'crossingDown', ownOperand('bollinger', {}, 'basis'))),
    }),
  },
  {
    id: 'momentum',
    name: 'stx.idea.momentum',
    what: 'stx.idea.momentumWhat',
    spark: [1, 2, 2, 3, 5, 7, 8, 10],
    rules: () => ({
      longEntry: when(move('movingUpPercent')),
      longExit: when(move('movingDownPercent')),
    }),
  },
  {
    id: 'safety',
    name: 'stx.idea.safety',
    what: 'stx.idea.safetyWhat',
    spark: [3, 5, 6, 8, 7, 5, 5, 5],
    rules: () => ({
      longEntry: when(compare(close, 'crossingUp', sma(50))),
      longExit: when(compare(close, 'crossingDown', sma(50))),
      stopLossPct: 8,
    }),
  },
  {
    id: 'turn',
    name: 'stx.idea.turn',
    what: 'stx.idea.turnWhat',
    spark: [8, 6, 4, 2, 2, 4, 6, 7],
    rules: () => {
      const line = ownOperand('macd', {}, 'macd');
      const signal = ownOperand('macd', {}, 'signal');
      return {
        longEntry: when(compare(line, 'crossingUp', signal)),
        longExit: when(compare(line, 'crossingDown', signal)),
      };
    },
  },
];

export function ideaPatch(idea: Idea) {
  const { longEntry, longExit, stopLossPct = 0 } = idea.rules();
  return {
    longEntry,
    longExit,
    shortEntry: none(),
    shortExit: none(),
    // Fractional units, so an expensive symbol still trades.
    settings: {
      ...structuredClone(DEFAULT_SETTINGS),
      fractional: true,
      stopLossPct,
    } as StrategySettings,
  };
}

/** A new strategy nobody has touched: no condition and the default settings. */
export const isBlank = (s: Strategy): boolean =>
  RULE_KEYS.every((k) => !s[k].conditions.length) &&
  JSON.stringify(s.settings) === JSON.stringify(DEFAULT_SETTINGS);

const operandsOf = (c: RuleCondition): (Operand | ConstOperand)[] =>
  c.kind === 'compare' ? [c.left, c.right] : [c.left];

const indicatorsOf = (s: Strategy): IndicatorOperand[] =>
  RULE_KEYS.flatMap((k) =>
    s[k].conditions.flatMap((c) =>
      operandsOf(c).filter((o): o is IndicatorOperand => o.kind === 'indicator'),
    ),
  );

const lengthOf = (op: IndicatorOperand): number | null =>
  typeof op.inputs.length === 'number' ? op.inputs.length : null;

/** Bars the longest indicator of the rules needs before it has a value. */
export const warmup = (s: Strategy): number =>
  Math.max(0, ...indicatorsOf(s).map((o) => lengthOf(o) ?? 0));

export type KnobKind = 'fast' | 'slow' | 'average' | 'rsi' | 'range';

export interface Knob {
  key: string;
  /** `length` and `level` are told apart by `of`. */
  label: KnobKind | 'length' | 'level' | 'rise' | 'fall' | 'within' | 'stop';
  /** The indicator, and for a level the rule and comparison it belongs to. */
  of?: { operand: IndicatorOperand; rule?: RuleKey; op?: CompareOp };
  value: number;
  min: number;
  max: number;
  step: number;
  unit: 'bars' | 'pct' | 'level';
  apply: (v: number) => Partial<Pick<Strategy, RuleKey | 'settings'>>;
}

/** Rewrite every condition of every rule. */
function mapRules(
  s: Strategy,
  fn: (c: RuleCondition, key: RuleKey) => RuleCondition,
): Partial<Pick<Strategy, RuleKey>> {
  return Object.fromEntries(
    RULE_KEYS.map((k) => [k, { ...s[k], conditions: s[k].conditions.map((c) => fn(c, k)) }]),
  );
}

type Side = 'left' | 'right';

/**
 * `type:length` pairs one condition compares with itself (two averages that met). Their sides are
 * two numbers again; anywhere else the same operand is one number.
 */
function metLengths(s: Strategy): Set<string> {
  const out = new Set<string>();
  for (const k of RULE_KEYS)
    for (const c of s[k].conditions) {
      if (c.kind !== 'compare') continue;
      const { left, right } = c;
      if (left.kind !== 'indicator' || right.kind !== 'indicator') continue;
      if (lengthOf(left) !== null && stableJson(left) === stableJson(right))
        out.add(`${left.type}:${lengthOf(left)}`);
    }
  return out;
}

function lengthKnobs(s: Strategy): Knob[] {
  const met = metLengths(s);
  const idOf = (op: IndicatorOperand, side: Side) => {
    const id = `${op.type}:${lengthOf(op)}`;
    return met.has(id) ? `${id}:${side}` : id;
  };
  const seen = new Map<string, IndicatorOperand>();
  for (const k of RULE_KEYS)
    for (const c of s[k].conditions)
      operandsOf(c).forEach((op, i) => {
        if (op.kind === 'indicator' && lengthOf(op) !== null && canCompute(op))
          seen.set(idOf(op, i ? 'right' : 'left'), op);
      });
  // Stable sort: of two equal lengths the left one stays first.
  const list = [...seen].sort(([, a], [, b]) => lengthOf(a)! - lengthOf(b)!);
  const averages = list.map(([, o]) => o).filter((o) => AVERAGES.has(o.type));
  return list.map(([id, op]) => {
    const n = lengthOf(op)!;
    // Of two sliders that could meet, neither passes the other: they would swap or fuse.
    const peers =
      AVERAGES.has(op.type) && averages.length === 2
        ? averages
        : list.map(([, o]) => o).filter((o) => o.type === op.type);
    const [low, high] = peers.length === 2 ? peers : [];
    const floor = op === high ? Math.min(n, lengthOf(low!)! + 1) : -Infinity;
    const ceil = op === low ? Math.max(n, lengthOf(high!)! - 1) : Infinity;
    const label: KnobKind | 'length' =
      AVERAGES.has(op.type) && averages.length === 2
        ? op === averages[0]
          ? 'fast'
          : 'slow'
        : AVERAGES.has(op.type)
          ? 'average'
          : op.type === 'rsi'
            ? 'rsi'
            : op.type === 'bollinger'
              ? 'range'
              : 'length';
    return {
      key: `length:${id}`,
      label,
      of: { operand: op },
      value: n,
      min: 2,
      max: Math.max(label === 'fast' ? 100 : 200, n),
      step: 1,
      unit: 'bars',
      apply: (v) => {
        const length = Math.min(ceil, Math.max(floor, v));
        const next = (o: Operand | ConstOperand, side: Side) =>
          o.kind === 'indicator' && idOf(o, side) === id && canCompute(o)
            ? ownOperand(o.type, { ...(o.inputs as InputValueMap), length }, o.outputId)
            : o;
        return mapRules(s, (c) =>
          c.kind === 'compare'
            ? { ...c, left: next(c.left, 'left') as Operand, right: next(c.right, 'right') }
            : ({ ...c, left: next(c.left, 'left') } as RuleCondition),
        );
      },
    };
  });
}

/** Constant levels of a bounded indicator (buy below 30, sell above 70). */
function levelKnobs(s: Strategy): Knob[] {
  const out: Knob[] = [];
  for (const k of RULE_KEYS)
    s[k].conditions.forEach((c, i) => {
      if (c.kind !== 'compare' || c.right.kind !== 'value') return;
      if (c.left.kind !== 'indicator') return;
      const scale = getIndicator(c.left.type)?.scaleRange;
      if (!scale) return;
      out.push({
        key: `level:${k}:${i}`,
        label: 'level',
        of: { operand: c.left, rule: k, op: c.op },
        value: c.right.value,
        ...scale,
        step: 1,
        unit: 'level',
        apply: (v) => ({
          [k]: {
            ...s[k],
            conditions: s[k].conditions.map((x, j) => (j === i ? { ...c, right: value(v) } : x)),
          },
        }),
      });
    });
  return out;
}

/** Percent moves and their windows; conditions sharing a number move together. */
function moveKnobs(s: Strategy): Knob[] {
  const amounts = new Map<string, Knob>();
  const windows = new Map<number, Knob>();
  for (const k of RULE_KEYS)
    for (const c of s[k].conditions) {
      if (c.kind !== 'moving') continue;
      if (c.op.endsWith('Percent')) {
        const up = c.op === 'movingUpPercent';
        const id = `${c.op}:${c.amount}`;
        amounts.set(id, {
          key: `amount:${id}`,
          label: up ? 'rise' : 'fall',
          value: c.amount,
          min: 0.5,
          max: Math.max(30, c.amount),
          step: 0.5,
          unit: 'pct',
          apply: (v) =>
            mapRules(s, (x) =>
              x.kind === 'moving' && x.op === c.op && x.amount === c.amount
                ? { ...x, amount: v }
                : x,
            ),
        });
      }
      windows.set(c.bars, {
        key: `bars:${c.bars}`,
        label: 'within',
        value: c.bars,
        min: 1,
        max: Math.max(100, c.bars),
        step: 1,
        unit: 'bars',
        apply: (v) =>
          mapRules(s, (x) => (x.kind === 'moving' && x.bars === c.bars ? { ...x, bars: v } : x)),
      });
    }
  // The buying move and its window first, then the selling move.
  const [first, ...rest] = [...amounts.values()];
  return [...(first ? [first] : []), ...windows.values(), ...rest];
}

/** At most three sliders: the numbers the rules turn on, then the safety stop. */
export function knobs(s: Strategy): Knob[] {
  const levels = levelKnobs(s);
  const own = [...(levels.length ? levels : lengthKnobs(s)), ...moveKnobs(s)].slice(0, 2);
  const stop = s.settings.stopLossPct;
  return [
    ...own,
    {
      key: 'stop',
      label: 'stop',
      value: stop,
      min: 0,
      max: Math.max(25, stop),
      step: 0.5,
      unit: 'pct',
      apply: (v) => ({ settings: { ...s.settings, stopLossPct: v } }),
    },
  ];
}
