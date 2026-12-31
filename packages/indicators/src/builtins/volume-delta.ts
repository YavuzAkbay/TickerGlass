import { defineIndicator } from '../registry';
import { FLOW_PARTIAL } from '../types';
import { EXCHANGES_INPUT, manyVenues } from './order-flow';

/**
 * Buy minus sell volume per bar from the host's order flow. While the newest
 * data is totalled across several exchanges, bars holding only one are dimmed,
 * as are bars that hold only part of the trades.
 */
export const VOLUME_DELTA = defineIndicator({
  id: 'volume-delta',
  name: 'Volume Delta',
  shortName: 'Delta',
  description:
    'Volume bought minus volume sold in each bar, showing whether buyers or sellers were more aggressive. Faded bars hold one exchange or only part of the trades (crypto and connected Level 2 sources).',
  category: 'volume',
  keywords: ['volume delta', 'delta', 'order flow', 'level 2', 'buy sell volume'],
  overlay: false,
  format: 'volume',
  usesOrderFlow: true,
  orderFlowVenues: (inputs) => inputs.exchanges,
  inputs: {
    exchanges: EXCHANGES_INPUT,
  },
  outputs: [
    {
      type: 'plot',
      id: 'delta',
      title: 'Delta',
      kind: 'columns',
      // 0: up, 1: down, 2: up (one exchange), 3: down (one exchange)
      color: ['#34C38F', '#F2626B', 'rgba(52, 195, 143, 0.4)', 'rgba(242, 98, 107, 0.4)'],
    },
  ],
  setup() {
    return (c) => {
      const i = c.i;
      const delta = c.flow.buy[i]! - c.flow.sell[i]!;
      const mask = c.flow.coverage[i]!;
      const dim =
        (mask & FLOW_PARTIAL) !== 0 ||
        (mask !== 0 && !manyVenues(mask) && manyVenues(c.flow.newest));
      c.set('delta', delta, (delta < 0 ? 1 : 0) + (dim ? 2 : 0));
    };
  },
});
