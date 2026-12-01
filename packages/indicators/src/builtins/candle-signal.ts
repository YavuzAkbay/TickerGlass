import { defineIndicator } from '../registry';
import { COLOR } from './common';
import {
  CANDLE_CORE_INPUTS,
  CANDLE_RULES,
  CANDLE_TOGGLE_INPUTS,
  detectCandlePatterns,
  type CandlePatternId,
} from './candle-core';

const BIAS = new Map<CandlePatternId, number>(CANDLE_RULES.map((p) => [p.id, p.bias]));

/**
 * Candlestick Signal: how many bullish and bearish candlestick patterns end on
 * each bar, as two column series (`bullish` is the count, `bearish` minus the
 * count) around a zero line. 0 where nothing fires, never NaN, so an alert can
 * read it ("bullish greater than 0"). Neutral patterns (doji) count in neither.
 * Same inputs and detector as Candlestick Patterns.
 */
export const CANDLE_SIGNAL = defineIndicator({
  id: 'candle-signal',
  name: 'Candlestick Signal',
  shortName: 'Candle Signal',
  description:
    'Counts the bullish and bearish candlestick patterns ending on each bar, as a series for alerts ("bullish greater than 0").',
  category: 'other',
  keywords: ['candlestick', 'candle', 'pattern', 'signal', 'alert', 'bullish', 'bearish'],
  overlay: false,
  precision: 0,
  inputs: { ...CANDLE_CORE_INPUTS, ...CANDLE_TOGGLE_INPUTS },
  warmup: { bars: (inputs) => inputs.avgBars + inputs.trendBars + 3 },
  outputs: [
    { type: 'hline', id: 'zero', title: 'Zero Line', value: 0, color: COLOR.level },
    { type: 'plot', id: 'bullish', title: 'Bullish', kind: 'columns', color: COLOR.green },
    { type: 'plot', id: 'bearish', title: 'Bearish', kind: 'columns', color: COLOR.red },
  ],
  setup({ inputs }) {
    const on = (id: CandlePatternId) => inputs[id];
    return (c) => {
      let bullish = 0;
      let bearish = 0;
      for (const id of detectCandlePatterns(c, c.i, inputs, on)) {
        const bias = BIAS.get(id)!;
        if (bias > 0) bullish++;
        else if (bias < 0) bearish--;
      }
      c.set('bullish', bullish);
      c.set('bearish', bearish);
    };
  },
});
