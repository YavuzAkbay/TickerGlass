import { defineIndicator } from '../../registry';
import { COLOR } from '../common';
import {
  PERIOD_INPUT,
  earningsPerShare,
  requireSameCurrency,
  trailingTwelveMonths,
  valueAt,
} from './common';

/**
 * Price to earnings: the bar's close over trailing earnings per share (see
 * `earningsPerShare`). Quarterly uses the
 * trailing twelve months; annual uses the latest fiscal year.
 */
export const PRICE_EARNINGS = defineIndicator({
  id: 'fin-pe',
  name: 'Price to Earnings',
  shortName: 'P/E',
  description: 'Price to Earnings: current price divided by EPS; the classic valuation multiple.',
  category: 'financials',
  keywords: ['pe', 'p/e', 'price to earnings', 'earnings multiple', 'valuation', 'financials'],
  overlay: false,
  format: 'price',
  precision: 2,
  usesFundamentals: true,
  inputs: { period: PERIOD_INPUT },
  outputs: [{ type: 'plot', id: 'pe', title: 'P/E', kind: 'line', color: COLOR.blue }],
  setup({ inputs, env }) {
    requireSameCurrency(env.fundamentals);
    const eps = earningsPerShare(env.fundamentals, inputs.period);
    const trailing = trailingTwelveMonths(eps, inputs.period);
    return (c) => {
      const e = valueAt(trailing, c.time[c.i]!);
      c.set('pe', e > 0 ? c.close[c.i]! / e : NaN);
    };
  },
});
