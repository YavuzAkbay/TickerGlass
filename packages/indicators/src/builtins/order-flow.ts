import { FLOW_PARTIAL, type EnumInputDef, type OrderFlowVenues } from '../types';

/** "Exchanges" input shared by the order flow built-ins. */
export const EXCHANGES_INPUT = {
  kind: 'enum',
  label: 'Exchanges',
  options: ['all', 'binance'],
  optionLabels: { all: 'All exchanges', binance: 'Binance only (longest history)' },
  default: 'all',
} as const satisfies EnumInputDef<OrderFlowVenues>;

/** True when the bit mask `mask` names more than one exchange. */
export function manyVenues(mask: number): boolean {
  const venues = mask & ~FLOW_PARTIAL;
  return (venues & (venues - 1)) !== 0;
}
