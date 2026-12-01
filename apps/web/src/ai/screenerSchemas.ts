/** Screener tool definitions (Standard and Full tiers); no runtime imports from tools.ts so the
 * tool list can be built while modules are still loading. See screenerTools.ts. */
import type { ToolSchema } from './tools';

export const SCREENER_TOOL_NAMES = ['screener_fields', 'screener_scan'] as const;

const RULE = `A rule is {"field","op","value"} or {"formula","op","value"}. Ops: > < >= <= = between in crossesAbove crossesBelow abovePct belowPct. value: a number, {"field":"<other field>"} to compare two fields, [lo, hi] for between, ["a","b"] for in, a string or boolean for = on enum or bool fields, {"field","pct"} for abovePct / belowPct. A formula is arithmetic over numeric field ids (e.g. "last / sma200 - 1", "abs(chg1d)") compared with a number or [lo, hi]; at most 10 per screen.`;

export const SCREENER_SCHEMAS: ToolSchema[] = [
  {
    type: 'function',
    function: {
      name: 'screener_fields',
      description:
        'List the screener fields you can filter and sort on: id, type, unit, allowed ops and enum values. Call it before screener_scan to get exact field ids. Read-only.',
      parameters: {
        type: 'object',
        properties: {
          category: {
            type: 'string',
            description:
              'Optional: meta, price, performance, technical, volume or fundamental. Omit for all.',
          },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'screener_scan',
      description: `Run a market screen on the nightly snapshot and return the matches (top rows plus the total). Read-only: it does not change anything; the user can open the screen in the screener from your answer. Use field ids from screener_fields. ${RULE}`,
      parameters: {
        type: 'object',
        properties: {
          universe: {
            type: 'object',
            description:
              'What to scan. {"kind":"class","cls":"stocks|etfs|commodities|crypto"} (default stocks), {"kind":"list","id":"<list id>"}, {"kind":"watchlist","name":"<watchlist name>"} or {"kind":"symbols","symbols":["AAPL",...]} (at most 1000).',
          },
          filter: {
            type: 'object',
            description:
              'A group: {"op":"and"|"or","rules":[rule | group, ...]}. At most 50 rules and one level of nested groups.',
          },
          sort: {
            type: 'object',
            description: '{"field":"<field id>","dir":"asc"|"desc"}; default by dollar volume.',
          },
          limit: {
            type: 'number',
            description: 'Rows to read back, 1 to 25 (default 10).',
          },
        },
        required: ['filter'],
      },
    },
  },
];
