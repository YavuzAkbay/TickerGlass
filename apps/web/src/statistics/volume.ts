import { isStatsSymbol } from './symbol';

/**
 * Whether an indicator has nothing to show on `symbol`: a statistic has no volume, so the Volume
 * indicator under its line is a row of zeros. In a pane of its own it stays, to be removed there.
 */
export const isEmptyVolume = (symbol: string, inst: { type: string; placement: string }): boolean =>
  inst.type === 'volume' && inst.placement === 'main' && isStatsSymbol(symbol);
