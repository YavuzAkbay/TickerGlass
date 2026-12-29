import { defineIndicator } from '../../registry';
import { COLOR } from '../common';
import { PERIOD_INPUT, earningsPerShare, trailingTwelveMonths, valueAt } from './common';

/**
 * Diluted earnings per share, split-adjusted like the bars (see `earningsPerShare`), plus the trailing
 * twelve months while on the quarterly basis.
 */
export const EPS = defineIndicator({
  id: 'fin-eps',
  name: 'Earnings Per Share',
  shortName: 'EPS',
  description:
    'Earnings per share: net income divided by shares outstanding, per reporting period.',
  category: 'financials',
  keywords: ['eps', 'earnings per share', 'diluted', 'income statement', 'financials'],
  overlay: false,
  format: 'price',
  precision: 2,
  usesFundamentals: true,
  inputs: {
    period: PERIOD_INPUT,
    ttm: { kind: 'bool', label: 'TTM', default: true, hideInTitle: true },
  },
  outputs: [
    { type: 'plot', id: 'eps', title: 'EPS', kind: 'step', color: COLOR.blue },
    { type: 'plot', id: 'ttm', title: 'TTM', kind: 'step', color: COLOR.orange },
  ],
  setup({ inputs, env }) {
    const eps = earningsPerShare(env.fundamentals, inputs.period);
    const ttm = trailingTwelveMonths(eps, inputs.period);
    return (c) => {
      c.set('eps', valueAt(eps, c.time[c.i]!));
      if (inputs.ttm) c.set('ttm', valueAt(ttm, c.time[c.i]!));
    };
  },
});
