import { defineIndicator } from '../registry';
import { COLOR } from './common';

/** Parabolic SAR, a bar-by-bar implementation of the standard recursion. */
export const PARABOLIC_SAR = defineIndicator({
  id: 'parabolic-sar',
  name: 'Parabolic SAR',
  shortName: 'SAR',
  description:
    'Parabolic SAR: trailing dots that flip below or above price, giving trailing-stop levels for trend trades.',
  category: 'trend',
  keywords: ['sar', 'parabolic', 'stop and reverse', 'trailing stop'],
  overlay: true,
  inputs: {
    start: { kind: 'float', label: 'Start', default: 0.02, min: 0, step: 0.01 },
    increment: { kind: 'float', label: 'Increment', default: 0.02, min: 0, step: 0.01 },
    max: { kind: 'float', label: 'Max Value', default: 0.2, min: 0, step: 0.01 },
  },
  outputs: [{ type: 'plot', id: 'sar', title: 'ParabolicSAR', kind: 'cross', color: COLOR.blue }],
  setup({ inputs, ta }) {
    const { start, increment, max } = inputs;
    // below: 1 when the SAR is below price (uptrend).
    // seed: index of the first bar with a finite high and low (-1 until there is one).
    const st = ta.vars({ result: NaN, maxMin: NaN, acc: NaN, below: 0, seed: -1 });
    return (c) => {
      const i = c.i;
      const high = c.high[i]!;
      const low = c.low[i]!;
      // A bar without a range would turn `result` into NaN for good: leave the state alone.
      if (!Number.isFinite(high) || !Number.isFinite(low)) return;
      if (st.seed < 0) {
        st.seed = i; // NaN on the first bar.
        return;
      }
      let first = false;
      if (Number.isNaN(st.result)) {
        if (c.close[i]! > c.close[st.seed]!) {
          st.below = 1;
          st.maxMin = high;
          st.result = c.low[st.seed]!;
        } else {
          st.below = 0;
          st.maxMin = low;
          st.result = c.high[st.seed]!;
        }
        first = true;
        st.acc = start;
      }
      st.result += st.acc * (st.maxMin - st.result);
      if (st.below) {
        if (st.result > low) {
          first = true;
          st.below = 0;
          st.result = Math.max(high, st.maxMin);
          st.maxMin = low;
          st.acc = start;
        }
      } else if (st.result < high) {
        first = true;
        st.below = 1;
        st.result = Math.min(low, st.maxMin);
        st.maxMin = high;
        st.acc = start;
      }
      if (!first) {
        if (st.below) {
          if (high > st.maxMin) {
            st.maxMin = high;
            st.acc = Math.min(st.acc + increment, max);
          }
        } else if (low < st.maxMin) {
          st.maxMin = low;
          st.acc = Math.min(st.acc + increment, max);
        }
      }
      // The SAR stays outside the range of the two previous bars (those that have one).
      for (let k = i - 1; k >= 0 && k >= i - 2; k--) {
        const bound = st.below ? c.low[k]! : c.high[k]!;
        if (Number.isFinite(bound))
          st.result = st.below ? Math.min(st.result, bound) : Math.max(st.result, bound);
      }
      c.set('sar', st.result);
    };
  },
});
