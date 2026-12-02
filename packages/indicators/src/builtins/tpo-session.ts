import { calendarPeriod } from '../calendar';
import { defineIndicator } from '../registry';
import { VP_INPUTS } from './vp-visible';

const DAY = 86_400;

/**
 * Time Price Opportunity (market) profile per trading session, computed and
 * drawn by the engine from the chart's bars. The values array marks the first
 * bar of every session as Volume Profile (Session) does. Intraday bars no longer
 * than the bracket only: otherwise (or with an unknown interval) nothing is
 * marked, so nothing is drawn.
 */
export const TPO_SESSION = defineIndicator({
  id: 'tpo-session',
  name: 'Market Profile / TPO (Session)',
  shortName: 'TPO',
  description:
    'Time Price Opportunity profile per session: how many time brackets traded at each price, with point of control, value area and initial balance. Intraday intervals no longer than the bracket.',
  category: 'volume',
  keywords: ['tpo', 'market profile', 'time price opportunity', 'initial balance', 'poc'],
  overlay: true,
  inputs: {
    bracket: { kind: 'int', label: 'Bracket (Minutes)', default: 30, min: 1, max: 1440 },
    ibBrackets: {
      kind: 'int',
      label: 'Initial Balance Brackets',
      default: 2,
      min: 0,
      max: 100,
      hideInTitle: true,
    },
    layout: VP_INPUTS.layout,
    rows: VP_INPUTS.rows,
    rowSize: VP_INPUTS.rowSize,
    valueArea: { ...VP_INPUTS.valueArea, label: 'Value Area TPO %' },
    widthPercent: { ...VP_INPUTS.widthPercent, default: 70 },
  },
  outputs: [
    {
      type: 'volumeProfile',
      id: 'tpo',
      title: 'TPO Profile',
      mode: 'tpo',
      rowsLayout: (inputs) => inputs.layout,
      rows: (inputs) => inputs.rows,
      rowSize: (inputs) => inputs.rowSize,
      valueArea: (inputs) => inputs.valueArea,
      widthPercent: (inputs) => inputs.widthPercent,
      placement: 'left',
      bracket: (inputs) => inputs.bracket,
      ibBrackets: (inputs) => inputs.ibBrackets,
      upColor: 'rgba(110, 155, 214, 0.3)',
      downColor: '#E0A93B',
      valueAreaUpColor: 'rgba(110, 155, 214, 0.7)',
      valueAreaDownColor: 'rgba(224, 169, 59, 0.7)',
      pocColor: '#DE6A4F',
    },
  ],
  setup({ inputs, ta, env }) {
    const fits =
      env.intervalSeconds > 0 &&
      env.intervalSeconds < DAY &&
      env.intervalSeconds <= inputs.bracket * 60;
    const s = ta.vars({ period: NaN });
    return (c) => {
      if (!fits) return;
      const period = calendarPeriod(c.time[c.i]!, 'session', c.env.timezone, c.env.session);
      if (period !== s.period) c.set('tpo', 1);
      s.period = period;
    };
  },
});
