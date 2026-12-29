import type { MessageKey } from '../../i18n';
import type { RangeWord } from './conditions';

/** Card wording of a range. */
export const RANGE_WORD_KEYS: Record<RangeWord, MessageKey> = {
  any: 'scx.wordAny',
  above: 'scx.wordAbove',
  atLeast: 'scx.wordAtLeast',
  below: 'scx.wordBelow',
  atMost: 'scx.wordAtMost',
  range: 'scx.wordRange',
};

/** The folded recipe's summary line. */
export function conditionsKey(n: number, counted: boolean): MessageKey {
  if (n === 0) return 'scx.noConditions';
  if (n === 1) return counted ? 'scx.conditionMatch' : 'scx.condition';
  return counted ? 'scx.conditionsMatch' : 'scx.conditions';
}
