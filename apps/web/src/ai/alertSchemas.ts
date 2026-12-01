/** Alert tool definition (Standard and Full tiers); no runtime imports from tools.ts so the tool
 * list can be built while modules are still loading. See alertTools.ts. */
import type { ToolSchema } from './tools';

const OPERAND = `An operand is a plain number (a price level), {"type":"price","field":"close|open|high|low|hl2|hlc3|ohlc4"} or {"type":"indicator","indicator":"<id from search_indicators>","inputs":{...},"output":"<plot id, default: first plot>"}.`;

export const ALERT_SCHEMAS: ToolSchema[] = [
  {
    type: 'function',
    function: {
      name: 'propose_alert',
      description: `Propose a price or indicator alert for the user to review. Read-only: nothing is created; the user opens the proposal in the alert dialog from your answer and saves it there. Only when the user asks for an alert or for alert suggestions. ${OPERAND} Ops: crossing, crossingUp, crossingDown, greater, less (need "right"), movingUp, movingDown (need "amount" in price units and "bars"), movingUpPercent, movingDownPercent (need "amount" in percent and "bars"), enteringChannel, exitingChannel, insideChannel, outsideChannel (need "upper" and "lower"). Indicators work on the chart's own symbol only; other symbols get price operands.`,
      parameters: {
        type: 'object',
        properties: {
          symbol: { type: 'string', description: 'Ticker; omit for the chart symbol' },
          interval: {
            type: 'string',
            description:
              'Bar interval of the alert such as 5m, 1h, 1D, 1W; omit for the chart interval',
          },
          left: {
            type: 'object',
            description: `The value that moves. ${OPERAND} Default: price close.`,
          },
          op: { type: 'string', description: 'The condition (see above)' },
          right: { description: `Target for the cross ops: an operand. ${OPERAND}` },
          upper: { description: 'Channel ops: upper bound, an operand' },
          lower: { description: 'Channel ops: lower bound, an operand' },
          amount: { type: 'number', description: 'Moving ops: the move' },
          bars: { type: 'number', description: 'Moving ops: over how many bars (whole number)' },
          trigger: {
            type: 'string',
            description:
              'once (default, then the alert ends), oncePerBar, oncePerBarClose (on the bar close) or everyTime',
          },
          name: { type: 'string', description: 'Optional name; omit for a generated one' },
          expires_in_days: { type: 'number', description: 'Optional: stop after 1 to 365 days' },
        },
        required: ['op'],
      },
    },
  },
];
