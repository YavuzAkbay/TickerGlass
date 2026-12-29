/**
 * Pure model of the recipe's condition cards: the range of a simple numeric rule, the slider
 * scale over a histogram, range wording and adding a typed condition to the rule draft.
 */
import {
  addNode,
  canAddRule,
  countGroups,
  emptyGroup,
  formatNumber,
  isFormula,
  isGroup,
  isNumeric,
  MAX_GROUPS,
  newKey,
  serializeGroup,
  updateRule,
  type EditFormula,
  type EditGroup,
  type EditNode,
  type EditRule,
} from '../rules/rules';
import type { FieldDef, FieldType, Histogram, RuleOp, RuleValue } from '../server/types';

export interface Bounds {
  lo: number | null;
  hi: number | null;
}

/** Operators the two handles of a card can express. */
const RANGE_OPS: readonly RuleOp[] = ['>', '>=', '<', '<=', 'between'];

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/** The range of a rule, or null when a card cannot show it (compare, text, cross, ...). */
export function rangeOfRule(rule: EditRule, def: FieldDef | undefined): Bounds | null {
  if (!def || !isNumeric(def.type) || !RANGE_OPS.includes(rule.op)) return null;
  const v: unknown = rule.value;
  if (rule.op === 'between') {
    if (v === null) return { lo: null, hi: null };
    return Array.isArray(v) ? { lo: num(v[0]), hi: num(v[1]) } : null;
  }
  if (v !== null && num(v) === null) return null;
  return rule.op === '>' || rule.op === '>=' ? { lo: num(v), hi: null } : { lo: null, hi: num(v) };
}

/** The rule with its range replaced; a one-sided operator the user chose is kept. */
export function ruleWithRange(rule: EditRule, def: FieldDef, { lo, hi }: Bounds): EditRule {
  if (lo !== null && hi !== null) return { ...rule, op: 'between', value: [lo, hi] };
  if (lo === null && hi === null) return { ...rule, value: null };
  const pick = (strict: RuleOp, loose: RuleOp): RuleOp =>
    rule.op === strict || rule.op === loose ? rule.op : def.ops.includes(loose) ? loose : strict;
  return lo !== null
    ? { ...rule, op: pick('>', '>='), value: lo }
    : { ...rule, op: pick('<', '<='), value: hi };
}

/** A value of a field in words: `$200B`, `3%`, `45`. */
export function formatValue(type: FieldType, v: number): string {
  const s = formatNumber(type, v);
  if (type === 'money') return s.startsWith('-') ? `-$${s.slice(1)}` : `$${s}`;
  return type === 'percent' ? `${s}%` : s;
}

export type RangeWord = 'any' | 'above' | 'atLeast' | 'below' | 'atMost' | 'range';

/** Which wording a range takes (`op` tells strict from inclusive). */
export function rangeWord({ lo, hi }: Bounds, op: RuleOp): RangeWord {
  if (lo !== null && hi !== null) return 'range';
  if (lo !== null) return op === '>' ? 'above' : 'atLeast';
  if (hi !== null) return op === '<' ? 'below' : 'atMost';
  return 'any';
}

// ------------------------------------------------------------ slider scale

/** Slider positions run 0..SCALE; the ends mean "no bound". */
export const SCALE = 1000;

type Domain = Pick<Histogram, 'min' | 'max' | 'log'>;

export function toPosition(d: Domain, v: number): number {
  const p = d.log
    ? Math.log(Math.max(v, d.min) / d.min) / Math.log(d.max / d.min)
    : (v - d.min) / (d.max - d.min);
  return Math.round(Math.max(0, Math.min(1, p)) * SCALE);
}

/** The value of a position, rounded to something readable. */
export function toValue(d: Domain, position: number, integer = false): number {
  const p = position / SCALE;
  const raw = d.log ? d.min * (d.max / d.min) ** p : d.min + (d.max - d.min) * p;
  if (integer) return Math.round(raw);
  if (d.log) return Number(raw.toPrecision(3));
  const step = 10 ** Math.floor(Math.log10((d.max - d.min) / 200));
  return Number((Math.round(raw / step) * step).toFixed(10));
}

// ------------------------------------------------------------ histogram

export const BINS = 26;
const LOG_SPAN = 50;

/** Same binning as the server's: 1st to 99th percentile, log when it spans a wide ratio. */
export function histogram(values: readonly number[]): Histogram | null {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const last = sorted.length - 1;
  let min = sorted[Math.round(last * 0.01)]!;
  let max = sorted[Math.round(last * 0.99)]!;
  if (max <= min) [min, max] = [sorted[0]!, sorted[last]!];
  if (max <= min) max = min + (Math.abs(min) || 1);
  const log = min > 0 && max / min > LOG_SPAN;
  const bins = Array<number>(BINS).fill(0);
  for (const v of sorted) {
    const x = Math.min(Math.max(v, min), max);
    const p = log ? Math.log(x / min) / Math.log(max / min) : (x - min) / (max - min);
    const i = Math.min(BINS - 1, Math.floor(p * BINS));
    bins[i] = bins[i]! + 1;
  }
  return { min, max, log, bins };
}

// ------------------------------------------------------------ cards and counts

/** An OR of several rules has no order to narrow by. */
export const stepsApply = (root: EditGroup): boolean => root.op === 'and' || root.rules.length < 2;

/** The top-level rules of a draft that reach the scan, as their index among the sent ones. */
export function sentIndexes(root: EditGroup): (number | null)[] {
  let sent = 0;
  return root.rules.map((node) =>
    serializeGroup({ key: root.key, op: 'and', rules: [node] }) ? sent++ : null,
  );
}

/** "N left" of every card: an unfinished rule narrows nothing. `undefined` = not known. */
export function leftPerCard(
  root: EditGroup,
  counts: readonly number[] | undefined,
  universe: number | undefined,
): (number | undefined)[] {
  const index = sentIndexes(root);
  const sent = index.filter((i) => i !== null).length;
  // Counts of an older rule list would sit on the wrong cards.
  if (!counts || counts.length !== sent || !stepsApply(root)) return index.map(() => undefined);
  let left = universe;
  return index.map((i) => (i === null ? left : (left = counts[i])));
}

/** Fields of the draft's rules and their operands, in order of appearance. */
export function fieldsOfDraft(root: EditGroup): string[] {
  const out = new Set<string>();
  const walk = (node: EditNode) => {
    if (isGroup<EditGroup>(node)) node.rules.forEach(walk);
    else if (!isFormula<EditFormula>(node)) {
      out.add(node.field);
      const v = node.value;
      if (v && typeof v === 'object' && !Array.isArray(v)) out.add(v.field);
    }
  };
  walk(root);
  return [...out];
}

export interface TypedCondition {
  field: string;
  op: RuleOp;
  value: RuleValue;
}

/**
 * Add a typed condition. A range rule on the same field is replaced, anything else is
 * appended so it narrows the results; null when the rule limits leave no room.
 */
export function addCondition(
  root: EditGroup,
  c: TypedCondition,
  defs: ReadonlyMap<string, FieldDef>,
): EditGroup | null {
  const def = defs.get(c.field);
  const same = root.rules.find(
    (n): n is EditRule =>
      !isGroup(n) && !isFormula(n) && n.field === c.field && rangeOfRule(n, def) !== null,
  );
  if (same && stepsApply(root) && RANGE_OPS.includes(c.op))
    return updateRule(root, same.key, { op: c.op, value: c.value });
  const rule: EditRule = { key: newKey(), field: c.field, op: c.op, value: c.value };
  if (!canAddRule(root)) return null;
  if (stepsApply(root)) return addNode({ ...root, op: 'and' }, root.key, rule);
  // An OR root: keep it as one group and narrow it with AND.
  if (root.rules.some((n) => isGroup(n)) || countGroups(root) >= MAX_GROUPS) return null;
  return { ...emptyGroup('and'), rules: [root, rule] };
}
