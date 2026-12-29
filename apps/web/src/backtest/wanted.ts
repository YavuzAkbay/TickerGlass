/** The indicators to run out of sight for a strategy's operands. */
import type { IndicatorOperand } from '@tickerglass/backtest';
import { isOutputRef } from '@tickerglass/indicators';
import type { IndicatorState } from '../indicators/model';
import { stableJson } from './stableJson';

export type Wanted = Pick<IndicatorOperand, 'type' | 'inputs'>;

/** Outputs of one indicator share an id. */
export const idOf = (op: Wanted): string => `${op.type}|${stableJson(op.inputs)}`;

const instance = (id: string, op: Wanted): IndicatorState => ({
  id,
  type: op.type,
  inputs: structuredClone(op.inputs) as IndicatorState['inputs'],
  styles: {},
  visible: true,
  visibility: null,
  placement: 'auto',
});

/** The operands' indicators, and the chart's instances their sources point at. */
export function wantedInstances(
  ops: readonly Wanted[],
  onChart: readonly IndicatorState[],
): IndicatorState[] {
  const out = new Map<string, IndicatorState>();
  const add = (inst: IndicatorState) => {
    if (out.has(inst.id)) return;
    for (const v of Object.values(inst.inputs)) {
      const source = isOutputRef(v) ? onChart.find((i) => i.id === v.instanceId) : undefined;
      if (source) add(source);
    }
    out.set(inst.id, inst);
  };
  for (const op of ops) add(instance(idOf(op), op));
  return [...out.values()];
}
