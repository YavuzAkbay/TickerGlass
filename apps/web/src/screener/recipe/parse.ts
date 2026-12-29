/**
 * "RSI below 35" -> a rule. Field names are the field list's own labels plus the aliases
 * below; anything the parser does not understand is refused rather than guessed. Pure.
 */
import type { FieldDef, FieldType, RuleOp } from '../server/types';

/** Extra ways to say a field (lower case, hyphens read as spaces). */
const ALIASES: Record<string, string[]> = {
  last: ['price', 'last', 'share price', 'stock price'],
  chg1d: ['change today', 'today', 'change', 'daily change', 'day change', 'change %'],
  gapPct: ['gap'],
  volume: ['volume'],
  avgVol30: ['average volume', 'avg volume'],
  relVol: ['relative volume', 'rel volume', 'rel vol', 'rvol'],
  avgDollarVol30: ['dollar volume'],
  perf1w: ['1 week return', 'weekly return', 'week return', '1 week', '1w'],
  perf1m: ['1 month return', 'monthly return', 'month return', '1 month', '1m'],
  perf3m: ['3 month return', '3 month', '3m'],
  perf6m: ['6 month return', '6 month', '6m'],
  perfYtd: ['year to date return', 'year to date', 'ytd return', 'ytd'],
  perf1y: ['1 year return', 'yearly return', 'year return', '1 year', '1y'],
  rsi14: ['rsi', 'rsi 14', 'relative strength'],
  rsi14W: ['weekly rsi', 'rsi weekly'],
  rsi14M: ['monthly rsi', 'rsi monthly'],
  sma20: ['sma 20', 'sma20', '20 day average'],
  sma50: ['sma 50', 'sma50', '50 day average'],
  sma200: ['sma 200', 'sma200', '200 day average'],
  pctVsSma20: ['vs sma 20', 'vs sma20'],
  pctVsSma50: ['vs sma 50', 'vs sma50'],
  pctVsSma200: ['vs sma 200', 'vs sma200', 'vs 200 day average', 'distance from 200 day average'],
  pctOffHi52: ['from 52 week high', 'off 52 week high', 'off high', 'from high', '52 week high'],
  pctOffLo52: ['from 52 week low', 'off 52 week low', 'off low', 'from low', '52 week low'],
  atrPct: ['atr %', 'atr percent'],
  atr14: ['atr'],
  daysSinceCross: ['days since cross'],
  mcap: ['market cap', 'market capitalization', 'market capitalisation', 'mkt cap', 'mcap', 'cap'],
  pe: ['p/e', 'pe', 'pe ratio', 'p/e ratio', 'price to earnings'],
  fwdPe: ['forward p/e', 'forward pe', 'fwd p/e', 'fwd pe'],
  eps: ['eps', 'earnings per share'],
  divYield: ['dividend yield', 'dividend', 'div yield', 'yield'],
  beta: ['beta'],
  daysToEarnings: ['days to earnings', 'earnings in'],
  insiderNetValue90d: ['insider net buying', 'insider buying'],
  insiderBuyers90d: ['insider buyers'],
  insiderSellers90d: ['insider sellers'],
};

export interface ParseField {
  id: string;
  label: string;
  aliases: string[];
  type: FieldType;
  ops: readonly RuleOp[];
  available: boolean;
}

const normalize = (text: string): string =>
  text
    .toLowerCase()
    .replace(/(?<=[a-z0-9])-(?=[a-z])/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

/** The numeric fields a condition can name. */
export function parseFields(
  defs: readonly Pick<FieldDef, 'id' | 'type' | 'ops' | 'available'>[],
  label: (id: string) => string,
): ParseField[] {
  return defs
    .filter((d) => ['number', 'percent', 'money', 'int'].includes(d.type))
    .map((d) => {
      const name = label(d.id);
      return {
        id: d.id,
        label: name,
        aliases: [...new Set([normalize(name), normalize(d.id), ...(ALIASES[d.id] ?? [])])],
        type: d.type,
        ops: d.ops,
        available: d.available,
      };
    });
}

export type ParseError =
  | { reason: 'empty' | 'field' | 'number' | 'direction' }
  | { reason: 'words'; words: string }
  | { reason: 'unavailable' | 'op'; field: ParseField };

export type Parsed =
  | { ok: true; field: string; op: RuleOp; value: number | [number, number] }
  | ({ ok: false } & ParseError);

interface Match {
  field: ParseField;
  start: number;
  end: number;
}

const isWordChar = (c: string | undefined): boolean => !!c && /[a-z0-9]/.test(c);

/** The longest field name in the text, on word boundaries. */
function findField(text: string, fields: readonly ParseField[]): Match | null {
  let best: Match | null = null;
  for (const field of fields)
    for (const alias of field.aliases) {
      if (!alias || (best && alias.length <= best.end - best.start)) continue;
      for (let at = text.indexOf(alias); at >= 0; at = text.indexOf(alias, at + 1)) {
        const end = at + alias.length;
        if (isWordChar(text[at - 1]) || isWordChar(text[end])) continue;
        best = { field, start: at, end };
        break;
      }
    }
  return best;
}

const SUFFIX: Record<string, number> = { k: 1e3, m: 1e6, b: 1e9, t: 1e12 };
const NUMBER = /(-)?\$?(\d+(?:\.\d+)?|\.\d+)\s*([kmbt](?![a-z]))?\s*%?/g;

const OPERATORS: [RegExp, RuleOp][] = [
  [/>=|≥|\bat least\b|\bno less than\b|\bminimum\b|\bmin\b|\bor more\b|\bor higher\b/, '>='],
  [
    /<=|≤|\bat most\b|\bno more than\b|\bmaximum\b|\bmax\b|\bup to\b|\bor less\b|\bor lower\b/,
    '<=',
  ],
  [/>|\babove\b|\bover\b|\bmore than\b|\bgreater than\b|\bhigher than\b|\bexceeds\b/, '>'],
  [/<|\bbelow\b|\bunder\b|\bless than\b|\blower than\b/, '<'],
  [/=|\bequals?\b|\bexactly\b/, '='],
];

/** Words that carry no meaning of their own. */
const FILLER =
  /\b(is|are|be|a|an|the|of|with|and|to|between|than|from|up|down|percent|usd|dollars|shares|times|x|stocks?|within)\b|[%$:,.]/g;

/** A market cap typed without a unit ("cap over 200") means billions. */
const BARE_CAP_BILLIONS = 1e5;

export function parseCondition(input: string, fields: readonly ParseField[]): Parsed {
  let text = normalize(input)
    .replace(/(\d),(?=\d{3}\b)/g, '$1')
    .replace(/(\d)\s*(thousand|million|billion|trillion)\b/g, (_, d: string, w: string) => {
      const s = { thousand: 'k', million: 'm', billion: 'b', trillion: 't' }[w] ?? '';
      return `${d}${s}`;
    })
    .replace(/(\d[kmbt%]?)\s*(?:-|–|\bto\b)\s*(?=\$?\.?\d)/g, '$1 and ');
  if (!text) return { ok: false, reason: 'empty' };

  // "within 5% of the 52 week high" reads as a bound on the distance.
  const within = /\bwithin (\d+(?:\.\d+)?)\s*%? of (?:the |its )?52 week (high|low)\b/.exec(text);
  if (within) {
    const id = within[2] === 'high' ? 'pctOffHi52' : 'pctOffLo52';
    const field = fields.find((f) => f.id === id);
    if (!field || text.replace(within[0], '').replace(FILLER, '').trim())
      return { ok: false, reason: 'field' };
    const n = Number(within[1]);
    return field.available
      ? {
          ok: true,
          field: id,
          op: within[2] === 'high' ? '>=' : '<=',
          value: id === 'pctOffHi52' ? -n : n,
        }
      : { ok: false, reason: 'unavailable', field };
  }

  const match = findField(text, fields);
  if (!match) return { ok: false, reason: 'field' };
  const { field } = match;
  if (!field.available) return { ok: false, reason: 'unavailable', field };
  text = `${text.slice(0, match.start)} ${text.slice(match.end)}`;

  const numbers: number[] = [];
  let badUnit = false;
  text = text.replace(NUMBER, (_, sign: string | undefined, digits: string, unit?: string) => {
    let n = Number(digits) * (unit ? SUFFIX[unit]! : 1);
    if (unit && field.type === 'percent') badUnit = true;
    if (!unit && field.id === 'mcap' && n < BARE_CAP_BILLIONS) n *= 1e9;
    numbers.push(sign ? -n : n);
    return ' ';
  });
  const between = /\bbetween\b|\band\b/.test(text) && numbers.length === 2;
  // "price above sma200": two fields, which the one-line form does not do.
  const second = numbers.length ? null : findField(text, fields);
  if (second) return { ok: false, reason: 'words', words: text.slice(second.start, second.end) };
  if (!numbers.length || badUnit || (numbers.length > 1 && !between))
    return { ok: false, reason: 'number' };

  let op: RuleOp | null = between ? 'between' : null;
  for (const [pattern, candidate] of OPERATORS) {
    if (!pattern.test(text)) continue;
    op ??= candidate;
    text = text.replace(new RegExp(pattern, 'g'), ' ');
  }
  // "down more than 5%" means a change below -5.
  const falling = /\bdown\b/.test(text) && field.type === 'percent';
  const rest = text.replace(FILLER, ' ').replace(/\s+/g, ' ').trim();
  if (rest) return { ok: false, reason: 'words', words: rest };
  if (!op) return { ok: false, reason: 'direction' };

  let values = numbers;
  // The distance below the high is stored negative; people type it positive.
  if (falling || (field.id === 'pctOffHi52' && numbers.every((n) => n > 0))) {
    values = numbers.map((n) => -Math.abs(n));
    const flip: Partial<Record<RuleOp, RuleOp>> = { '>': '<', '>=': '<=', '<': '>', '<=': '>=' };
    op = flip[op] ?? op;
  }
  if (!field.ops.includes(op)) return { ok: false, reason: 'op', field };
  return op === 'between'
    ? {
        ok: true,
        field: field.id,
        op,
        value: [Math.min(values[0]!, values[1]!), Math.max(values[0]!, values[1]!)],
      }
    : { ok: true, field: field.id, op, value: values[0]! };
}

/** Fields to offer while a name is being typed (nothing once a number is there). */
export function suggestFields(
  input: string,
  fields: readonly ParseField[],
  limit = 6,
): ParseField[] {
  const q = normalize(input);
  if (!q || /\d\s*[kmbt%]?$/.test(q) || /[<>=]|\b(above|below|over|under|between)\b/.test(q))
    return [];
  const rank = (f: ParseField): number =>
    f.label.toLowerCase().startsWith(q)
      ? 0
      : f.aliases.some((a) => a.startsWith(q))
        ? 1
        : f.aliases.some((a) => a.includes(q))
          ? 2
          : 3;
  return fields
    .filter((f) => f.available && rank(f) < 3)
    .sort((a, b) => rank(a) - rank(b))
    .slice(0, limit);
}
