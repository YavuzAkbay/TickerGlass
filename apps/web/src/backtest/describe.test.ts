import { newStrategy, type Rule, type Strategy } from '@tickerglass/backtest';
import { describe, expect, it } from 'vitest';
import { translate, type MessageKey, type MessageParams } from '../i18n';
import { describeStrategy, hasEntry, verdict } from './describe';

const t = (key: MessageKey, params?: MessageParams) => translate('en', key, params);

const sma = (n: number) =>
  ({
    kind: 'indicator',
    instanceId: `s${n}`,
    type: 'sma',
    inputs: { length: n },
    outputId: 'ma',
    title: `SMA ${n}`,
  }) as const;

const cross = (op: 'crossingUp' | 'crossingDown'): Rule => ({
  match: 'all',
  conditions: [{ kind: 'compare', left: sma(20), op, right: sma(50) }],
});

const make = (patch: Partial<Strategy>): Strategy => ({ ...newStrategy('s', 'S'), ...patch });

describe('describeStrategy', () => {
  it('asks for a rule when there is none', () => {
    const s = newStrategy('s', 'S');
    expect(describeStrategy(s, t)).toBe(
      'No entry rule yet. Add a condition to buy or to sell short.',
    );
    expect(hasEntry(s)).toBe(false);
  });

  it('says entry, exit and stops of a long strategy', () => {
    const s = make({ longEntry: cross('crossingUp'), longExit: cross('crossingDown') });
    s.settings.stopLossPct = 8;
    expect(describeStrategy(s, t)).toBe(
      'Buy when the 20-bar average crosses above the 50-bar average. Sell when the 20-bar average crosses below the 50-bar average, or after losing 8%.',
    );
    s.settings.takeProfitPct = 20;
    s.longExit = { match: 'all', conditions: [] };
    expect(describeStrategy(s, t)).toBe(
      'Buy when the 20-bar average crosses above the 50-bar average. Sell after losing 8% or gaining 20%.',
    );
  });

  it('covers any, moving, signal, values and the short side', () => {
    const s = make({
      longEntry: {
        match: 'any',
        conditions: [
          {
            kind: 'moving',
            left: { kind: 'price', field: 'close' },
            op: 'movingUpPercent',
            amount: 2,
            bars: 1,
          },
          { kind: 'signal', left: sma(9) },
        ],
      },
      shortEntry: {
        match: 'all',
        conditions: [
          {
            kind: 'compare',
            left: { kind: 'price', field: 'hl2' },
            op: 'less',
            right: { kind: 'value', value: 12.5 },
          },
        ],
      },
    });
    expect(describeStrategy(s, t)).toBe(
      'Buy when the close rises by 2% in one bar or the 9-bar average shows up. Sell when the short rule fires. ' +
        'Sell short when HL2 is below 12.5. Buy back when the long rule fires.',
    );
  });

  it('says so when a position is never closed', () => {
    expect(describeStrategy(make({ longEntry: cross('crossingUp') }), t)).toContain(
      'It never sells.',
    );
  });
});

describe('verdict', () => {
  const stats = { netProfit: 1000, openPnl: 680, initialCapital: 10_000, buyHoldPct: 79.2 };

  it('counts the open trade and rounds a large gap to whole points', () => {
    const v = verdict(stats);
    expect(v.strategyPct).toBeCloseTo(16.8);
    expect(v.lead).toBe(-62);
  });

  it('keeps a decimal on a small gap and has none without a holding figure', () => {
    expect(verdict({ ...stats, buyHoldPct: 15.55 }).lead).toBe(1.3);
    expect(verdict({ ...stats, buyHoldPct: NaN }).lead).toBeNaN();
  });
});
