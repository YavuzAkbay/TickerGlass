/** A strategy's rules in plain words, and how its return compares with holding. */
import type {
  BacktestStats,
  IndicatorOperand,
  Operand,
  Rule,
  RuleCondition,
  Strategy,
} from '@tickerglass/backtest';
import { getIndicator, resolveInputs } from '@tickerglass/indicators';
import type { MessageKey, MessageParams } from '../i18n';

export const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

export type T = (key: MessageKey, params?: MessageParams) => string;

/** Everyday names for the common indicators, when only the length differs from the usual. */
function plainName(op: IndicatorOperand, t: T): string | null {
  const def = getIndicator(op.type);
  if (!def) return null;
  const usual = resolveInputs(def, {});
  if (Object.entries(op.inputs).some(([k, v]) => k !== 'length' && usual[k] !== v)) return null;
  const n = Number(op.inputs.length ?? usual.length);
  switch (`${op.type}.${op.outputId}`) {
    case 'sma.ma':
      return t('stx.name.sma', { n });
    case 'ema.ma':
      return t('stx.name.ema', { n });
    case 'rsi.rsi':
      return n === usual.length ? t('stx.name.rsi') : t('stx.name.rsiN', { n });
    case 'bollinger.upper':
      return t('stx.name.bandTop', { n });
    case 'bollinger.basis':
      return t('stx.name.bandMid', { n });
    case 'bollinger.lower':
      return t('stx.name.bandLow', { n });
    case 'macd.macd':
      return t('stx.name.macd');
    case 'macd.signal':
      return t('stx.name.macdSignal');
    case 'volume.volume':
      return t('stx.name.volume');
    case 'volume.ma':
      return t('stx.name.volumeAverage', { n: Number(op.inputs.maLength) });
    default:
      return null;
  }
}

export function operandName(op: Operand | { kind: 'value'; value: number }, t: T): string {
  if (op.kind === 'value') return String(op.value);
  if (op.kind === 'indicator') return plainName(op, t) ?? op.title;
  const f = op.field;
  return f === 'close' || f === 'open' || f === 'high' || f === 'low'
    ? t(`stx.say.${f}`)
    : f.toUpperCase();
}

function condition(c: RuleCondition, t: T): string {
  const left = operandName(c.left, t);
  if (c.kind === 'signal') return t('stx.say.signal', { left });
  if (c.kind === 'compare') return t(`stx.say.${c.op}`, { left, right: operandName(c.right, t) });
  return t(`stx.say.${c.op}`, {
    left,
    amount: c.amount,
    span: c.bars === 1 ? t('stx.say.oneBar') : t('stx.say.bars', { bars: c.bars }),
  });
}

const when = (rule: Rule, t: T): string =>
  rule.conditions
    .map((c) => condition(c, t))
    .join(` ${t(rule.match === 'all' ? 'stx.say.and' : 'stx.say.or')} `);

export function describeStrategy(s: Strategy, t: T): string {
  const { stopLossPct: loss, takeProfitPct: gain } = s.settings;
  const stops =
    loss > 0 && gain > 0
      ? t('stx.say.both', { loss, gain })
      : loss > 0
        ? t('stx.say.losing', { pct: loss })
        : gain > 0
          ? t('stx.say.gaining', { pct: gain })
          : '';
  const long = s.longEntry.conditions.length > 0;
  const short = s.shortEntry.conditions.length > 0;
  const exit = (rule: Rule, side: 'sell' | 'cover', reverses: boolean): string => {
    if (rule.conditions.length)
      return stops
        ? t(`stx.say.${side}WhenOr`, { when: when(rule, t), stops })
        : t(`stx.say.${side}When`, { when: when(rule, t) });
    if (stops) return t(`stx.say.${side}Stops`, { stops });
    return t(reverses ? `stx.say.${side}Reverse` : `stx.say.${side}Never`);
  };
  const out: string[] = [];
  if (long)
    out.push(t('stx.say.buy', { when: when(s.longEntry, t) }), exit(s.longExit, 'sell', short));
  if (short)
    out.push(t('stx.say.short', { when: when(s.shortEntry, t) }), exit(s.shortExit, 'cover', long));
  return out.length ? out.join(' ') : t('stx.say.none');
}

export const hasEntry = (s: Strategy): boolean =>
  s.longEntry.conditions.length > 0 || s.shortEntry.conditions.length > 0;

export interface Verdict {
  /** Total return in percent, the open trade included. */
  strategyPct: number;
  holdPct: number;
  /** `strategyPct - holdPct` in points, as shown; NaN without a holding figure. */
  lead: number;
}

export function verdict(
  s: Pick<BacktestStats, 'netProfit' | 'openPnl' | 'initialCapital' | 'buyHoldPct'>,
): Verdict {
  const strategyPct = ((s.netProfit + s.openPnl) / s.initialCapital) * 100;
  const raw = strategyPct - s.buyHoldPct;
  // Whole points once the gap is large; "by 0 points" never shows.
  const lead = Math.abs(raw) >= 10 ? Math.round(raw) : Math.round(raw * 10) / 10;
  return { strategyPct, holdPct: s.buyHoldPct, lead };
}
