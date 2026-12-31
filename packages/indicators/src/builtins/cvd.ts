import { FLOW_PARTIAL } from '../types';
import { calendarPeriod } from '../calendar';
import { defineIndicator } from '../registry';
import { COLOR } from './common';
import { EXCHANGES_INPUT } from './order-flow';

const DAY = 86_400;

/**
 * Running total of volume delta. Bars without order flow are gaps and leave the
 * total unchanged; a mark shows where the set of exchanges in the data changes
 * and where complete data takes over from incomplete.
 */
export const CVD = defineIndicator({
  id: 'cvd',
  name: 'Cumulative Volume Delta',
  shortName: 'CVD',
  description:
    'Running total of volume bought minus volume sold, showing whether buying or selling pressure has been building. A diamond marks a change of exchanges or the start of complete data (crypto and connected Level 2 sources).',
  category: 'volume',
  keywords: ['cvd', 'cumulative volume delta', 'delta', 'order flow', 'level 2'],
  overlay: false,
  format: 'volume',
  warmup: { kind: 'cumulative' },
  usesOrderFlow: true,
  orderFlowVenues: (inputs) => inputs.exchanges,
  inputs: {
    reset: {
      kind: 'enum',
      label: 'Reset',
      options: ['day', 'week', 'never'],
      optionLabels: { day: 'Every day', week: 'Every week', never: 'Never' },
      default: 'day',
      hideInTitle: true,
    },
    exchanges: EXCHANGES_INPUT,
  },
  outputs: [
    { type: 'plot', id: 'cvd', title: 'CVD', kind: 'line', color: COLOR.blue },
    {
      type: 'shape',
      id: 'coverage',
      title: 'Coverage changed',
      shape: 'diamond',
      location: 'bottom',
      size: 'tiny',
      color: COLOR.orange,
    },
  ],
  setup({ inputs, ta }) {
    // mask, partial: coverage of the last bar with data (mask 0: none yet).
    const s = ta.vars({ period: NaN, sum: 0, mask: 0, partial: 0 });
    return (c) => {
      const i = c.i;
      // A bar as long as the period would restart the total every bar: keep it running.
      const length = c.env.intervalSeconds;
      const reset =
        (inputs.reset === 'day' && length >= DAY) || (inputs.reset === 'week' && length >= 7 * DAY)
          ? 'never'
          : inputs.reset;
      if (reset !== 'never') {
        const period = calendarPeriod(
          c.time[i]!,
          reset === 'day' ? 'session' : 'week',
          c.env.timezone,
          c.env.session,
        );
        if (period !== s.period) s.sum = 0;
        s.period = period;
      }
      const delta = c.flow.buy[i]! - c.flow.sell[i]!;
      if (delta !== delta) return; // no data: a gap, the total stays
      s.sum += delta;
      c.set('cvd', s.sum);
      const flags = c.flow.coverage[i]!;
      const mask = flags & ~FLOW_PARTIAL;
      if (!mask) return;
      const partial = flags & FLOW_PARTIAL ? 1 : 0;
      // The running bar is not finished, so complete data does not begin on it.
      const complete = s.partial && !partial && !c.isLast;
      if (complete || (s.mask && mask !== s.mask)) c.set('coverage', 1);
      s.mask = mask;
      if (partial || !c.isLast) s.partial = partial;
    };
  },
});
