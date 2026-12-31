import { defineIndicator } from '../registry';

/**
 * Buy and sell volume at each price inside every bar. The indicator only
 * declares the output: the host feeds the price levels to the engine
 * (`chart.setFootprint`), grouped by the `rowSize` input (0 = automatic).
 */
export const FOOTPRINT = defineIndicator({
  id: 'footprint',
  name: 'Footprint',
  shortName: 'Footprint',
  description:
    'Shows inside each candle how much was bought and sold at every price (crypto and connected Level 2 sources).',
  category: 'volume',
  keywords: ['footprint', 'order flow', 'delta', 'level 2', 'bid ask', 'imbalance'],
  overlay: true,
  inputs: {
    rowSize: {
      kind: 'float',
      label: 'Row Size (0 = auto)',
      default: 0,
      min: 0,
      hideInTitle: true,
    },
    display: {
      kind: 'enum',
      label: 'Numbers',
      options: ['bidAsk', 'delta', 'total'],
      optionLabels: { bidAsk: 'Sell x Buy', delta: 'Delta', total: 'Total' },
      default: 'bidAsk',
    },
    imbalance: {
      kind: 'float',
      label: 'Imbalance Ratio (0 = off)',
      default: 3,
      min: 0,
      hideInTitle: true,
    },
  },
  outputs: [
    {
      type: 'footprint',
      id: 'footprint',
      title: 'Footprint',
      display: (inputs) => inputs.display,
      imbalance: (inputs) => inputs.imbalance,
      buyColor: '#34C38F',
      sellColor: '#F2626B',
      pocColor: '#E0A93B',
      textColor: '',
    },
  ],
  setup() {
    return () => {};
  },
});
