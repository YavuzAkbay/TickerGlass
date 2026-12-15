/**
 * Quick-trade line: one typed line (`buy 10 aapl 182.5`, `sell all nvda`, `div aapl 12.40`,
 * `deposit 5000 eur`) becomes a transaction form. Pure; the caller supplies live quotes and
 * open positions. The result is checked with the same rules as the full form.
 */
import type { TxKind } from '@tickerglass/portfolio';
import { isKnownCurrency } from './currencies';
import { fmtMoney, fmtQty } from './fmt';
import { tradePrefill } from './logTrade';
import {
  emptyForm,
  KIND_LABEL,
  KIND_RULES,
  parseTyped,
  toLocalInput,
  validateTxForm,
  type TxFormField,
  type TxFormState,
} from './txForm';

const VERBS: Record<string, TxKind> = {
  buy: 'buy',
  b: 'buy',
  bought: 'buy',
  sell: 'sell',
  s: 'sell',
  sold: 'sell',
  dividend: 'dividend',
  div: 'dividend',
  d: 'dividend',
  split: 'split',
  fee: 'fee',
  interest: 'interest',
  int: 'interest',
  deposit: 'cashIn',
  dep: 'cashIn',
  withdraw: 'cashOut',
  withdrawal: 'cashOut',
  wd: 'cashOut',
};

/** Words that take the next number as the fee (commission or withholding tax). */
const FEE_WORDS = new Set(['fee', 'fees', 'commission', 'comm', 'tax', 'wht']);

export interface QuickQuote {
  last: number | null;
  /** Quote currency as the feed reports it (may be a sub-unit like GBp). */
  currency: string | null;
}

export interface QuickContext {
  baseCurrency: string;
  quote: (symbol: string) => QuickQuote | undefined;
  /** Open quantity and currency of a symbol, if held. */
  position: (symbol: string) => { quantity: number; currency: string } | undefined;
  now?: Date;
}

export type QuickResult =
  | { state: 'empty' }
  /** Not parseable yet; `hint` says what is missing or wrong. `symbol` lets the caller fetch a quote. */
  | { state: 'invalid'; hint: string; symbol: string | null; form: TxFormState | null }
  | {
      state: 'ok';
      form: TxFormState;
      summary: string;
      /** The price came from the live quote, not from the line. */
      livePrice: boolean;
      symbol: string | null;
    };

/** Syntax help for the input's placeholder and tooltip. */
export const QUICK_HELP =
  'buy 10 AAPL 182.5 · sell all NVDA · div AAPL 12.40 tax 1.8 · deposit 5000 EUR · split NVDA 10 · add "yesterday" or 2026-12-01 for the date';

const FIELD_LABEL: Partial<Record<TxFormField, string>> = {
  symbol: 'symbol',
  quantity: 'quantity',
  price: 'price',
  amount: 'amount',
  fee: 'fee',
  currency: 'currency',
  time: 'date',
};

function dateOf(token: string, now: Date): Date | null {
  const t = token.toLowerCase();
  if (t === 'today' || t === 'now') return now;
  if (t === 'yesterday') {
    const d = new Date(now);
    d.setDate(d.getDate() - 1);
    return d;
  }
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(token);
  if (!m) return null;
  const d = new Date(
    Number(m[1]),
    Number(m[2]) - 1,
    Number(m[3]),
    now.getHours(),
    now.getMinutes(),
  );
  return d.getMonth() === Number(m[2]) - 1 ? d : null;
}

/** A number token: `182.5`, `$182.5`, `@182.5`, `1,000`. NaN when malformed, null if not numeric. */
function numberOf(token: string): number | null {
  const t = token.replace(/^[@$€£¥]+/, '');
  if (!/^[+-]?[\d.,]+$/.test(t)) return null;
  const n = parseTyped(t);
  return n === null ? null : n;
}

/** `4:1` (4-for-1) or `1:10` (1-for-10) as a ratio. */
function ratioOf(token: string): number | null {
  const m = /^(\d+(?:\.\d+)?)[:/](\d+(?:\.\d+)?)$/.exec(token);
  if (!m) return null;
  const a = Number(m[1]);
  const b = Number(m[2]);
  return a > 0 && b > 0 ? a / b : null;
}

const tidy = (n: number): string => String(Number(n.toPrecision(10)));

export function parseQuickTrade(input: string, ctx: QuickContext): QuickResult {
  const tokens = input.trim().split(/\s+/).filter(Boolean);
  if (!tokens.length) return { state: 'empty' };
  const now = ctx.now ?? new Date();

  const kind = VERBS[tokens[0]!.toLowerCase()];
  if (!kind)
    return {
      state: 'invalid',
      hint: 'Start with buy, sell, div, deposit, withdraw, fee, interest or split',
      symbol: null,
      form: null,
    };
  const rules = KIND_RULES[kind];

  let symbol: string | null = null;
  let currency: string | null = null;
  let date: Date | null = null;
  let all = false;
  let fee: number | null = null;
  let ratio: number | null = null;
  const nums: number[] = [];

  for (let i = 1; i < tokens.length; i++) {
    const tok = tokens[i]!;
    const low = tok.toLowerCase();
    const bad = (hint: string): QuickResult => ({ state: 'invalid', hint, symbol, form: null });
    if (tok === '@' || low === 'at' || low === 'x' || low === 'shares' || low === 'sh') continue;
    if (FEE_WORDS.has(low) && kind !== 'fee') {
      const n = numberOf(tokens[i + 1] ?? '');
      if (n === null || Number.isNaN(n)) return bad(`Put a number after "${tok}"`);
      fee = n;
      i++;
      continue;
    }
    if (low === 'all') {
      if (kind !== 'sell') return bad('"all" only works with sell');
      all = true;
      continue;
    }
    const d = dateOf(tok, now);
    if (d) {
      date = d;
      continue;
    }
    const r = kind === 'split' ? ratioOf(tok) : null;
    if (r !== null) {
      ratio = r;
      continue;
    }
    const n = numberOf(tok);
    if (n !== null) {
      if (Number.isNaN(n)) return bad(`"${tok}" is not a number`);
      nums.push(n);
      continue;
    }
    const up = tok.toUpperCase();
    // A currency code once the symbol is known (or for cash rows, which have no symbol).
    if (isKnownCurrency(up) && (symbol !== null || rules.symbol !== 'req')) {
      currency = up;
      continue;
    }
    if (rules.symbol === 'none') return bad(`${KIND_LABEL[kind]} takes no symbol`);
    if (symbol !== null) return bad(`Unexpected "${tok}"`);
    symbol = up;
  }

  // Positional numbers per kind.
  let quantity: number | null = null;
  let price: number | null = null;
  let amount: number | null = null;
  const take = () => nums.shift() ?? null;
  if (kind === 'buy' || kind === 'sell') {
    if (!all) quantity = take();
    price = take();
  } else if (kind === 'split') {
    quantity = ratio ?? take();
  } else {
    amount = take();
  }
  if (nums.length)
    return {
      state: 'invalid',
      hint: `Too many numbers for ${KIND_LABEL[kind].toLowerCase()}`,
      symbol,
      form: null,
    };

  const held = symbol ? ctx.position(symbol) : undefined;
  if (all) {
    if (!symbol)
      return { state: 'invalid', hint: 'Which symbol? e.g. sell all NVDA', symbol, form: null };
    if (!held || held.quantity <= 0)
      return { state: 'invalid', hint: `No open ${symbol} position`, symbol, form: null };
    quantity = held.quantity;
  }

  // Price and currency: what was typed, then the holding, then the live quote, then the base.
  const q = symbol ? ctx.quote(symbol) : undefined;
  const pre = symbol && q ? tradePrefill(symbol, q.currency, q.last, ctx.baseCurrency) : null;
  const ccy =
    currency ?? held?.currency ?? (q?.currency ? pre?.currency : null) ?? ctx.baseCurrency;
  // The live price only fills in when it is quoted in the row's currency.
  let livePrice = false;
  if ((kind === 'buy' || kind === 'sell') && price === null && pre?.price != null) {
    if (pre.currency === ccy) {
      price = pre.price;
      livePrice = true;
    }
  }

  const form: TxFormState = {
    ...emptyForm(kind, { currency: ccy, now: date ?? now }),
    symbol: symbol ?? '',
    quantity: quantity === null ? '' : tidy(quantity),
    price: price === null ? '' : tidy(price),
    amount: amount === null ? '' : tidy(amount),
    fee: fee === null || !rules.fee ? '' : tidy(fee),
  };
  if (date) form.time = toLocalInput(date);

  const res = validateTxForm(form);
  if (!res.ok) {
    const [field, msg] = Object.entries(res.errors)[0] ?? [];
    const label = FIELD_LABEL[field as TxFormField] ?? field;
    const hint =
      field === 'price' && msg === 'Required' && symbol
        ? `Price needed: no live quote for ${symbol} yet`
        : `${label ? label.charAt(0).toUpperCase() + label.slice(1) : 'Input'}: ${msg?.toLowerCase()}`;
    return { state: 'invalid', hint, symbol, form };
  }
  return { state: 'ok', form, summary: summarize(form), livePrice, symbol };
}

/** Human preview, e.g. "Buy 10 AAPL @ $182.50 = $1,825.00 + $1.00 fee". */
export function summarize(form: TxFormState): string {
  const n = (s: string) => parseTyped(s) ?? 0;
  const c = form.currency;
  const fee = n(form.fee);
  const sym = form.symbol ? ` ${form.symbol}` : '';
  switch (form.kind) {
    case 'buy':
    case 'sell': {
      const gross = n(form.quantity) * n(form.price);
      const feeTxt = fee > 0 ? ` ${form.kind === 'buy' ? '+' : '−'} ${fmtMoney(fee, c)} fee` : '';
      return `${KIND_LABEL[form.kind]} ${fmtQty(n(form.quantity))}${sym} @ ${fmtMoney(n(form.price), c)} = ${fmtMoney(gross, c)}${feeTxt}`;
    }
    case 'split':
      return `Split${sym} ${fmtQty(n(form.quantity))}-for-1`;
    case 'dividend':
    case 'interest':
      return `${KIND_LABEL[form.kind]}${sym} ${fmtMoney(n(form.amount), c)}${fee > 0 ? ` − ${fmtMoney(fee, c)} tax` : ''}`;
    default:
      return `${KIND_LABEL[form.kind]}${sym} ${fmtMoney(n(form.amount), c)}`;
  }
}
