/**
 * The server screener's recipe: every top-level rule of the draft is a card, plain-number
 * rules with a draggable distribution. The draft stays the contract filter, so saved screens
 * round-trip unchanged; the full rule editor is under "Advanced rules".
 */
import { useMemo, useState, type ReactNode } from 'react';
import { useT, type MessageKey } from '../../i18n';
import { NodeEditor, RuleBuilder } from '../rules/RuleBuilder';
import {
  countRules,
  emptyGroup,
  fieldIndex,
  fieldLabel,
  isFormula,
  isGroup,
  removeNode,
  serializeGroup,
  summarize,
  updateRule,
  type EditFormula,
  type EditGroup,
  type EditNode,
  type EditRule,
  type RuleIssue,
} from '../rules/rules';
import type { DistributionRequest, FieldDef, Universe as ScanUniverse } from '../server/types';
import { AddCondition } from './AddCondition';
import { AdvancedRow } from './AdvancedRow';
import { NarrowRow } from './NarrowRow';
import { StartFrom, type Preset } from './StartFrom';
import {
  addCondition,
  formatValue,
  leftPerCard,
  rangeOfRule,
  rangeWord,
  ruleWithRange,
  stepsApply,
  type Bounds,
} from './conditions';
import { ConditionCard } from './ConditionCard';
import { parseFields } from './parse';
import { conditionsKey, RANGE_WORD_KEYS } from './words';
import { RecipePanel } from './RecipePanel';
import { useDistribution } from './useDistribution';

/** Fields shown as "Narrow by" rows when a class universe says which values exist. */
const CHOICE_FIELDS = ['group', 'exchange'] as const;
type ChoiceField = (typeof CHOICE_FIELDS)[number];

const isChoice = (node: EditNode): node is EditRule & { field: ChoiceField } =>
  !isGroup(node) &&
  !isFormula(node) &&
  (CHOICE_FIELDS as readonly string[]).includes(node.field) &&
  (node.op === 'in' || node.op === '=');

const chosen = (rule: EditRule): string[] =>
  Array.isArray(rule.value)
    ? rule.value.filter((v): v is string => typeof v === 'string')
    : typeof rule.value === 'string' && rule.value
      ? [rule.value]
      : [];

/** Numeric fields of the top-level range cards, for the histograms. */
export function histogramFields(root: EditGroup, fields: readonly FieldDef[]): string[] {
  const index = fieldIndex(fields);
  const out = new Set<string>();
  for (const n of root.rules)
    if (!isGroup(n) && !isFormula(n)) {
      const def = index.get(n.field);
      if (def?.available && rangeOfRule(n, def)) out.add(n.field);
    }
  return [...out];
}

interface Props {
  draft: EditGroup;
  onChange: (next: EditGroup) => void;
  fields: readonly FieldDef[] | null;
  fieldsFailed: boolean;
  issues: readonly RuleIssue[];
  /** Some rule is wrong: no counts until it is fixed. */
  blocking: boolean;
  universe: ScanUniverse;
  /** Group names and exchanges of the scanned class (none for lists and symbols). */
  choices: Record<ChoiceField, readonly string[]>;
  groupName: string;
  /** Matches of the current scan, for the folded summary. */
  total: number | null;
  onManageScripts: () => void;
  universeField: ReactNode;
  presets: readonly Preset[];
}

export function ServerRecipe({
  draft,
  onChange,
  fields,
  fieldsFailed,
  issues,
  blocking,
  universe,
  choices,
  groupName,
  total,
  onManageScripts,
  universeField,
  presets,
}: Props) {
  const t = useT();
  const [advanced, setAdvanced] = useState(false);
  const index = useMemo(() => fieldIndex(fields ?? []), [fields]);
  const label = (id: string) => index.get(id)?.label ?? fieldLabel(id);
  const parsable = useMemo(
    () => parseFields(fields ?? [], (id) => index.get(id)?.label ?? fieldLabel(id)),
    [fields, index],
  );

  const filter = serializeGroup(draft);
  const req: DistributionRequest | null =
    fields && !blocking ? { universe, filter, fields: histogramFields(draft, fields) } : null;
  const data = useDistribution(req);
  const left = leftPerCard(draft, data?.counts, data?.universe);

  const patchRule = (rule: EditRule, next: EditRule) =>
    onChange(updateRule(draft, rule.key, { op: next.op, value: next.value }));

  const choiceName = (field: ChoiceField) => (field === 'group' ? groupName : t('scr.exchange'));

  const choose = (field: ChoiceField, rule: EditRule | undefined, next: string[]) => {
    if (!rule) {
      const added = addCondition(draft, { field, op: 'in', value: next }, index);
      if (added) onChange(added);
    } else if (next.length) onChange(updateRule(draft, rule.key, { op: 'in', value: next }));
    else onChange(removeNode(draft, rule.key));
  };

  // Sector and exchange rules of an AND screen are the "Narrow by" rows, not condition blocks.
  const narrow = CHOICE_FIELDS.flatMap((field) => {
    if (!stepsApply(draft) || !index.get(field)?.available) return [];
    const rule = draft.rules.find(
      (n): n is EditRule & { field: ChoiceField } => isChoice(n) && n.field === field,
    );
    return choices[field].length > (rule ? 0 : 1) ? [{ field, rule }] : [];
  });
  const narrowed = new Set(narrow.flatMap((n) => (n.rule ? [n.rule.key] : [])));

  const card = (node: EditNode, i: number) => {
    const remove = () => onChange(removeNode(draft, node.key));
    const editor = fields ? (
      <NodeEditor
        node={node}
        root={draft}
        fields={fields}
        issues={issues}
        onChange={onChange}
        onManageScripts={onManageScripts}
      />
    ) : undefined;
    const rule = !isGroup(node) && !isFormula(node) ? node : null;
    const def = rule ? index.get(rule.field) : undefined;
    const bounds = rule ? rangeOfRule(rule, def) : null;
    const name = isGroup<EditGroup>(node)
      ? t(node.op === 'and' ? 'scx.allOf' : 'scx.anyOf')
      : isFormula<EditFormula>(node)
        ? t('scx.formula')
        : label(node.field);
    const issue = issues.find((x) => x.key === node.key && x.code !== 'incomplete');

    let words: string;
    if (rule && def && bounds) words = rangeText(bounds, rule, def);
    else {
      const sent = serializeGroup({ key: draft.key, op: 'and', rules: [node] });
      const text = sent ? summarize(sent, fields ?? []) : t('scx.unfinished');
      words = text.startsWith(`${name} `) ? text.slice(name.length + 1) : text;
    }
    if (issue) words = t('scx.invalid');
    const histogram = rule ? data?.fields[rule.field] : undefined;

    return (
      <ConditionCard
        key={node.key}
        name={name}
        words={words}
        left={left[i]}
        universe={data?.universe}
        onRemove={remove}
        editor={editor}
        slider={
          rule && def && bounds && histogram
            ? {
                histogram,
                bounds,
                handles: 'both',
                integer: def.type === 'int',
                format: (v) => formatValue(def.type, v),
                onChange: (b) => patchRule(rule, ruleWithRange(rule, def, b)),
              }
            : undefined
        }
      />
    );
  };

  function rangeText(bounds: Bounds, rule: EditRule, def: FieldDef): string {
    const word = rangeWord(bounds, rule.op);
    const key: MessageKey = RANGE_WORD_KEYS[word];
    const f = (v: number | null) => (v === null ? '' : formatValue(def.type, v));
    return t(key, { v: f(bounds.lo ?? bounds.hi), lo: f(bounds.lo), hi: f(bounds.hi) });
  }

  const ruleCount = countRules(draft);
  const summaryText = filter ? summarize(filter, fields ?? []) : '';
  const folded = t(conditionsKey(draft.rules.length, total !== null), {
    n: draft.rules.length,
    m: total ?? 0,
  });

  const conditions = draft.rules.some((n) => !narrowed.has(n.key));

  return (
    <RecipePanel label={t('scx.recipe')} summary={folded}>
      <div className="scr-recipe-top">
        {universeField}
        <AddCondition
          fields={parsable}
          onAdd={(c) => {
            const next = addCondition(draft, c, index);
            if (next) onChange(next);
            return !!next;
          }}
        />
      </div>
      {draft.rules.length > 1 && !stepsApply(draft) ? (
        <p className="scr-recipe-note">{t('scx.matchingAny')}</p>
      ) : null}
      {conditions ? (
        draft.rules.map((node, i) => (narrowed.has(node.key) ? null : card(node, i)))
      ) : (
        <StartFrom presets={presets} />
      )}
      {narrow.length ? (
        <section className="scr-sec" aria-label={t('scx.narrowBy')}>
          <h3>{t('scx.narrowBy')}</h3>
          {narrow.map(({ field, rule }) => (
            <NarrowRow
              key={field}
              testId={`scr-choice-${field}`}
              name={choiceName(field)}
              options={choices[field]}
              selected={rule ? chosen(rule) : []}
              multi
              onChange={(next) => choose(field, rule, next)}
            />
          ))}
        </section>
      ) : null}
      <AdvancedRow
        label={t('scx.advanced')}
        count={ruleCount}
        open={advanced}
        onToggle={() => setAdvanced((o) => !o)}
        onClear={ruleCount > 0 ? () => onChange(emptyGroup()) : undefined}
        summary={summaryText}
        testId="scr-rules-btn"
        clearTestId="scr-clear-rules"
      >
        {fields ? (
          <RuleBuilder
            draft={draft}
            onChange={onChange}
            fields={fields}
            issues={[...issues]}
            onManageScripts={onManageScripts}
          />
        ) : (
          <div className="scr-rb rb-loading">
            {fieldsFailed ? t('scr.rb.fieldsFailed') : t('scr.loading')}
          </div>
        )}
      </AdvancedRow>
    </RecipePanel>
  );
}
