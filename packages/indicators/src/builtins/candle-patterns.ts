import { defineIndicator } from '../registry';
import { COLOR } from './common';
import {
  CANDLE_CORE_INPUTS,
  CANDLE_RULES,
  CANDLE_TOGGLE_INPUTS,
  detectCandlePatterns,
  type CandlePatternId,
} from './candle-core';

const BIAS_COLOR = { 1: COLOR.green, '-1': COLOR.red, 0: COLOR.level } as const;

/**
 * Candlestick Patterns: labelled markers on the last candle of each recognised
 * pattern (one shape output per pattern, NaN where it does not fire or its
 * toggle is off). Bullish patterns sit below the bar, bearish and neutral above.
 * Decided from bars up to the marked bar, so it does not repaint (the forming
 * bar can change until it closes, like any indicator).
 */
export const CANDLE_PATTERNS = defineIndicator({
  id: 'candle-patterns',
  name: 'Candlestick Patterns',
  shortName: 'Candles',
  description:
    'Marks classic candlestick patterns on the chart: doji, hammer, engulfing, harami, stars, soldiers and crows, and more.',
  category: 'other',
  keywords: [
    'candlestick',
    'candle',
    'pattern',
    'doji',
    'hammer',
    'engulfing',
    'harami',
    'morning star',
    'evening star',
    'marubozu',
    'shooting star',
    'hanging man',
    'tweezer',
    'three white soldiers',
    'three black crows',
    'piercing',
    'dark cloud',
  ],
  overlay: true,
  inputs: { ...CANDLE_CORE_INPUTS, ...CANDLE_TOGGLE_INPUTS },
  warmup: { bars: (inputs) => inputs.avgBars + inputs.trendBars + 3 },
  outputs: CANDLE_RULES.map(
    (p) =>
      ({
        type: 'shape',
        id: p.id,
        title: p.name,
        shape: p.bias === 1 ? 'labelUp' : 'labelDown',
        location: p.bias === 1 ? 'belowBar' : 'aboveBar',
        size: 'small',
        color: BIAS_COLOR[p.bias],
        text: p.text,
        textColor: '#ffffff',
      }) as const,
  ),
  setup({ inputs }) {
    const on = (id: CandlePatternId) => inputs[id];
    return (c) => {
      const fired = new Set(detectCandlePatterns(c, c.i, inputs, on));
      for (const p of CANDLE_RULES) c.set(p.id, fired.has(p.id) ? 1 : NaN);
    };
  },
});
