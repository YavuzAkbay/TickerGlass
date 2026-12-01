/**
 * Alert proposals (Standard and Full tiers): the model describes an alert, the browser builds and
 * validates it exactly like the alert dialog does, and the panel offers "Review alert", which
 * opens the dialog prefilled. Read-only: nothing is created here. See docs/design/ai-alerts.md.
 */
import {
  CHANNEL_OPS,
  CROSS_OPS,
  MOVING_OPS,
  PRICE_FIELDS,
  TRIGGER_MODES,
  describeCondition,
  isChannelOp,
  isCrossOp,
  type AlertIn,
  type ChartInstance,
  type ConditionOp,
  type PriceField,
  type SeriesOperand,
  type TriggerMode,
} from '@tickerglass/alerts';
import { isUserScriptType, type InputValueMap } from '@tickerglass/indicators';
import { isObj } from '../persist/net';
import { currentAlertContext } from '../alerts/dialog/context';
import { baseForm } from '../alerts/dialog/defaults';
import { formToAlert, numberText, type FormState, type TargetForm } from '../alerts/dialog/form';
import { indicatorOperand, indicatorsAllowed, type AlertContext } from '../alerts/dialog/sources';
import { coerceInputs, findIndicatorDef } from './catalog';
import { fail, prune, result, type ToolResult } from './toolResult';

const OPS: readonly ConditionOp[] = [...CROSS_OPS, ...MOVING_OPS, ...CHANNEL_OPS];
const MAX_EXPIRY_DAYS = 365;

type Parsed<T> = { ok: true; value: T } | { ok: false; error: string };
const bad = (error: string): { ok: false; error: string } => ({ ok: false, error });

const str = (v: unknown): string => (typeof v === 'string' ? v : '');
const finite = (v: unknown): number | null => {
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() ? Number(v) : NaN;
  return Number.isFinite(n) ? n : null;
};

/** A price field or an indicator output as an alert operand; indicators need not be on the chart. */
function seriesOperand(
  raw: Record<string, unknown>,
  ctx: AlertContext,
  symbol: string,
  where: string,
): Parsed<SeriesOperand> {
  const kind = str(raw.type).toLowerCase() || ('indicator' in raw ? 'indicator' : 'price');
  if (kind === 'price') {
    const field = (str(raw.field).toLowerCase() || 'close') as PriceField;
    const hit = PRICE_FIELDS.find((f) => f.toLowerCase() === field.toLowerCase());
    return hit
      ? { ok: true, value: { kind: 'price', field: hit } }
      : bad(`${where}: price field must be one of ${PRICE_FIELDS.join(', ')}`);
  }
  if (kind !== 'indicator')
    return bad(`${where}: type must be "price" or "indicator" (or a plain number)`);
  if (!indicatorsAllowed(ctx, symbol))
    return bad(
      `${where}: indicators work on the chart's symbol (${ctx.symbol}) only; use a price level for ${symbol}`,
    );
  const name = str(raw.indicator) || str(raw.id);
  const def = name ? findIndicatorDef(name) : undefined;
  if (!def) return bad(`${where}: unknown indicator "${name}"; find its id with search_indicators`);
  if (isUserScriptType(def.id))
    return bad(`${where}: user scripts are not offered in AI proposals`);
  const { inputs, errors } = coerceInputs(def, raw.inputs);
  if (errors.length) return bad(`${where}: ${errors.join('; ')}`);
  const plots = def.outputs.filter((o) => o.type === 'plot');
  const want = str(raw.output).toLowerCase();
  const out = want
    ? plots.find((o) => o.id.toLowerCase() === want || o.title.toLowerCase() === want)
    : plots[0];
  if (!out)
    return bad(
      `${where}: ${want ? `"${str(raw.output)}" is not a plot of ${def.id}` : `${def.id} has no plot`}; plots: ${plots.map((o) => o.id).join(', ') || 'none'}`,
    );
  // `coerceInputs` checked every value against the definition.
  const instance: ChartInstance = {
    id: 'ai-source',
    type: def.id,
    inputs: inputs as InputValueMap,
  };
  const operand = indicatorOperand({ ...ctx, indicators: [instance] }, instance.id, out.id);
  return operand
    ? { ok: true, value: operand }
    : bad(`${where}: ${def.name} cannot drive an alert (it repaints)`);
}

/** A level (number) or an operand: one side of a condition. */
function target(
  raw: unknown,
  ctx: AlertContext,
  symbol: string,
  where: string,
): Parsed<TargetForm> {
  const n = finite(raw);
  if (n !== null)
    return { ok: true, value: { kind: 'value', text: numberText(n, ctx.decimals + 2) } };
  if (!isObj(raw)) return bad(`${where}: give a number or an operand object`);
  if (str(raw.type).toLowerCase() === 'value') {
    const v = finite(raw.value);
    return v === null
      ? bad(`${where}: value must be a number`)
      : { ok: true, value: { kind: 'value', text: numberText(v, ctx.decimals + 2) } };
  }
  const s = seriesOperand(raw, ctx, symbol, where);
  return s.ok ? { ok: true, value: { kind: 'source', operand: s.value } } : s;
}

export interface Proposal {
  form: FormState | null;
  alert: AlertIn | null;
  /** "AAPL Crossing Up 190.00" style condition text. */
  condition: string;
  errors: string[];
}

/** What the model asked for as a checked alert form, or every reason it is not one. Pure. */
export function buildProposal(args: Record<string, unknown>, ctx: AlertContext): Proposal {
  const errors: string[] = [];
  const fail1 = (e: string): void => void errors.push(e);
  const symbol = str(args.symbol).trim().toUpperCase() || ctx.symbol;
  const form = baseForm(ctx, symbol);
  const interval = str(args.interval).trim();
  if (interval) form.interval = interval;

  const op = OPS.find((o) => o.toLowerCase() === str(args.op).toLowerCase());
  if (!op) fail1(`op must be one of ${OPS.join(', ')}`);

  if (isObj(args.left)) {
    const left = seriesOperand(args.left, ctx, symbol, 'left');
    if (left.ok) form.left = left.value;
    else fail1(left.error);
  } else if (args.left !== undefined && args.left !== null) {
    fail1('left must be an operand object (default: the close price)');
  }

  if (op) {
    form.op = op;
    if (isCrossOp(op)) {
      if (args.right === undefined || args.right === null) fail1(`${op} needs "right"`);
      else {
        const t = target(args.right, ctx, symbol, 'right');
        if (t.ok) form.right = t.value;
        else fail1(t.error);
      }
    } else if (isChannelOp(op)) {
      const up = target(args.upper, ctx, symbol, 'upper');
      const lo = target(args.lower, ctx, symbol, 'lower');
      if (!up.ok) fail1(up.error);
      if (!lo.ok) fail1(lo.error);
      if (up.ok && lo.ok) form.channel = { kind: 'bounds', upper: up.value, lower: lo.value };
    } else {
      const amount = finite(args.amount);
      const bars = finite(args.bars);
      if (amount === null) fail1(`${op} needs "amount"`);
      else form.amount = numberText(amount);
      if (bars === null) fail1(`${op} needs "bars"`);
      else form.bars = String(bars);
    }
  }

  if (args.trigger !== undefined && args.trigger !== null) {
    const t = TRIGGER_MODES.find((m) => m.toLowerCase() === str(args.trigger).toLowerCase());
    if (t) form.trigger = t as TriggerMode;
    else fail1(`trigger must be one of ${TRIGGER_MODES.join(', ')}`);
  }
  if (typeof args.name === 'string' && args.name.trim()) form.name = args.name.trim();
  if (args.expires_in_days !== undefined && args.expires_in_days !== null) {
    const d = finite(args.expires_in_days);
    if (d === null || d < 1 || d > MAX_EXPIRY_DAYS)
      fail1(`expires_in_days must be between 1 and ${MAX_EXPIRY_DAYS}`);
    else form.expiresAt = new Date(Date.now() + d * 86_400_000).toISOString();
  }

  if (errors.length) return { form: null, alert: null, condition: '', errors };
  const checked = formToAlert(form, {
    ...(ctx.registry ? { registry: ctx.registry } : {}),
    names: { precision: ctx.decimals },
  });
  if (!checked.ok)
    return {
      form: null,
      alert: null,
      condition: '',
      errors: checked.errors.map((e) => `${e.path || 'alert'}: ${e.message}`),
    };
  return {
    form: { ...form, name: checked.alert.name },
    alert: checked.alert,
    condition: describeCondition(checked.alert, { precision: ctx.decimals }),
    errors: [],
  };
}

export function proposeAlertTool(args: Record<string, unknown>): ToolResult {
  const ctx = currentAlertContext();
  const p = buildProposal(args, ctx);
  if (!p.form || !p.alert)
    return fail(
      `the alert is not valid: ${p.errors.join('; ')}`,
      `Alert rejected (${p.errors.length} problem${p.errors.length === 1 ? '' : 's'})`,
    );
  const a = p.alert;
  const last = ctx.lastPrice(a.symbol);
  const r = result(
    prune({
      proposed: true,
      name: a.name,
      symbol: a.symbol,
      interval: a.interval,
      condition: p.condition,
      trigger: a.spec.trigger,
      expiresAt: a.expiresAt,
      lastPrice: last,
      note: 'Not created yet: the user reviews it in the alert dialog (Review alert button) and saves it. An alert only notifies; it is not a recommendation.',
    }),
    `Proposed alert: ${a.name}`,
  );
  return { ...r, alertForm: p.form };
}
