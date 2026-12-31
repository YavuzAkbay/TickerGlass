/**
 * Indicator values for the tester without touching the chart: the same
 * definitions and compute path the chart's indicator worker uses, run over the
 * displayed bars.
 */
import type { IndicatorOperand } from '@tickerglass/backtest';
import { intervalSeconds, parseInterval } from '@tickerglass/engine';
import {
  BarStore,
  IndicatorInstance,
  coerceInputs,
  externalSymbols,
  getIndicator,
  isUserScriptType,
  resolveInputs,
  sourceRefs,
  timeframeInputValue,
  usesEvents,
  usesFundamentals,
  usesOptions,
  usesOrderFlow,
  type BarArrays,
  type BarsEnv,
  type InputValueMap,
} from '@tickerglass/indicators';
import { studyTitle } from '../indicators/model';
import { stableJson } from './stableJson';

/** A built-in that needs nothing but the chart's own bars, with its inputs filled in; else null. */
function selfContained(type: string, inputs: InputValueMap) {
  const def = isUserScriptType(type) ? undefined : getIndicator(type);
  if (!def) return null;
  let full: InputValueMap;
  try {
    full = resolveInputs(def, inputs);
  } catch {
    // Inputs from another version: the operand is reported as missing.
    return null;
  }
  const needsMore =
    timeframeInputValue(def, full) !== '' ||
    usesEvents(def, full) ||
    usesFundamentals(def, full) ||
    usesOptions(def, full) ||
    usesOrderFlow(def, full) ||
    def.outputs.some((o) => o.type === 'footprint') ||
    sourceRefs(def, full).length > 0 ||
    externalSymbols(def, full).length > 0;
  return needsMore ? null : { def, inputs: full };
}

export const canCompute = (op: Pick<IndicatorOperand, 'type' | 'inputs'>): boolean =>
  selfContained(op.type, op.inputs as InputValueMap) !== null;

export interface ComputeEnv {
  timezone: string;
  session: string | null;
  interval: string;
}

function seconds(interval: string): number {
  try {
    return intervalSeconds(parseInterval(interval));
  } catch {
    // Same as the chart: an unknown interval string means "unknown".
    return 0;
  }
}

/** All outputs of one indicator over `bars`, or null when it cannot be computed here. */
export function computeValues(
  op: Pick<IndicatorOperand, 'type' | 'inputs'>,
  bars: BarArrays,
  env: ComputeEnv,
): Record<string, Float64Array> | null {
  const ready = selfContained(op.type, op.inputs as InputValueMap);
  if (!ready) return null;
  const store = new BarStore();
  store.setAll(bars);
  const inst = new IndicatorInstance(ready.def, ready.inputs);
  const barsEnv: BarsEnv = {
    timezone: env.timezone,
    session: env.session,
    intervalSeconds: seconds(env.interval),
  };
  inst.setEnv(barsEnv);
  inst.computeAll(store);
  if (inst.status.state === 'error') return null;
  return Object.fromEntries(
    Object.entries(inst.values).map(([id, v]) => [id, v.subarray(0, store.length)]),
  );
}

/**
 * An operand the tester computes itself. The id is made of the settings, so it
 * never follows a chart instance whose settings differ.
 */
export function ownOperand(
  type: string,
  inputs: InputValueMap,
  outputId: string,
): IndicatorOperand {
  const def = getIndicator(type);
  if (!def) throw new Error(`Unknown indicator "${type}"`);
  // A script's settings may be from an older version of it.
  const full = isUserScriptType(type) ? coerceInputs(def, inputs) : resolveInputs(def, inputs);
  const outputs = def.outputs.filter((o) => o.type === 'plot' || o.type === 'shape');
  const at = outputs.findIndex((o) => o.id === outputId);
  const title = studyTitle(def, full, () => undefined);
  return {
    kind: 'indicator',
    instanceId: `bt:${type}:${Object.entries(full)
      .map(([k, v]) => `${k}=${typeof v === 'object' ? stableJson(v) : String(v)}`)
      .sort()
      .join(',')}`,
    type,
    inputs: full,
    outputId,
    // The main line goes by the indicator's name, the others by both.
    title: at > 0 || outputs[at]?.type === 'shape' ? `${title}: ${outputs[at]!.title}` : title,
  };
}
