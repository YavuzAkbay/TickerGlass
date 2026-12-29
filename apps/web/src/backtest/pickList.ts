/** What the picker of a rule offers for a search text. */
import type { Operand, RuleCondition } from '@tickerglass/backtest';
import type { AnyIndicatorDefinition } from '@tickerglass/indicators';
import { groupByCategory, searchIndicators, wordsOf } from '../indicators/catalog';
import type { T } from './describe';
import { READY, operandOf, usableOutputs, type AnyOperand } from './operands';

export type Picked = { condition: RuleCondition } | { operand: AnyOperand };

export interface PickItem {
  key: string;
  label: string;
  /** Second line: the full name, or why it cannot be used. */
  hint?: string;
  disabled?: boolean;
  pick: () => Picked;
}

export interface PickSection {
  key: string;
  title: string;
  items: PickItem[];
}

export interface ChartOperand {
  label: string;
  operand: Operand;
}

export interface PickOptions {
  query: string;
  defs: readonly AnyIndicatorDefinition[];
  onChart: readonly ChartOperand[];
  prices: readonly ChartOperand[];
  /** `condition`: a new condition; `left` and `right`: one side of an existing one. */
  mode: 'condition' | 'left' | 'right';
}

const MAX_LINES = 12;

export function pickList({ query, defs, onChart, prices, mode }: PickOptions, t: T): PickSection[] {
  const words = wordsOf(query);
  const has = (text: string) => words.every((w) => text.toLowerCase().includes(w));
  // A mark is there or not: nothing to compare another line with.
  const outputs = (d: AnyIndicatorDefinition) =>
    usableOutputs(d).filter((o) => mode !== 'right' || o.type === 'plot');
  const named = (d: AnyIndicatorDefinition) => has(`${d.name} ${d.shortName}`);
  const usable = defs.filter((d) => outputs(d).length > 0);
  const drawings = mode === 'right' ? [] : defs.filter((d) => usableOutputs(d).length === 0);

  const indicator = (d: AnyIndicatorDefinition): PickItem => ({
    key: d.id,
    label: d.name,
    pick: () => ({ operand: operandOf(d) }),
  });
  const known = (prefix: string) => (o: ChartOperand, i: number) => ({
    key: `${prefix}:${i}`,
    label: o.label,
    pick: () => ({ operand: o.operand }),
  });

  const sections: PickSection[] = [];
  const add = (key: string, title: string, items: PickItem[]) => {
    if (items.length) sections.push({ key, title, items });
  };
  if (mode === 'condition')
    add(
      'popular',
      t('stx.group.popular'),
      READY.map((r) => ({
        key: `ready:${r.id}`,
        label: t(r.label),
        ...(r.what ? { hint: t(r.what) } : {}),
        pick: () => ({ condition: r.make() }),
      })).filter((r) => has(`${r.label} ${r.hint ?? ''}`)),
    );
  if (mode === 'right' && has(t('stx.number')))
    add('number', '', [
      {
        key: 'number',
        label: t('stx.number'),
        pick: () => ({ operand: { kind: 'value', value: 0 } }),
      },
    ]);
  add('price', t('stx.group.price'), prices.filter((o) => has(o.label)).map(known('price')));
  add('chart', t('stx.group.chart'), onChart.filter((o) => has(o.label)).map(known('chart')));

  if (words.length) {
    add('found', t('stx.group.indicators'), searchIndicators([...usable], query).map(indicator));
    // "hammer" finds the candle pattern, not only the indicator that marks it.
    add(
      'lines',
      t('stx.group.lines'),
      usable
        .filter((d) => outputs(d).length > 1 && !named(d))
        .flatMap((d) =>
          outputs(d)
            .filter((o) => has(o.title))
            .map((o) => ({
              key: `${d.id}:${o.id}`,
              label: o.title,
              hint: d.name,
              pick: () => ({ operand: operandOf(d, o.id) }),
            })),
        )
        .slice(0, MAX_LINES),
    );
  } else {
    const byName = [...usable].sort((a, b) => a.name.localeCompare(b.name));
    const own = byName.filter((d) => d.id.startsWith('user:'));
    add('own', t('stx.group.own'), own.map(indicator));
    for (const g of groupByCategory(byName.filter((d) => !own.includes(d))))
      add(g.key, g.title, g.defs.map(indicator));
  }
  add(
    'drawing',
    t('stx.group.drawing'),
    (words.length ? searchIndicators([...drawings], query) : drawings).map((d) => ({
      ...indicator(d),
      hint: t('stx.pick.drawing'),
      disabled: true,
    })),
  );
  return sections;
}
