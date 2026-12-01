import { describe, expect, it, vi } from 'vitest';
import type { AlertContext } from '../alerts/dialog/sources';

const live = vi.hoisted(() => ({ ctx: null as unknown }));
vi.mock('../alerts/dialog/context', () => ({ currentAlertContext: () => live.ctx }));

const { buildProposal, proposeAlertTool } = await import('./alertTools');
const { initialForm } = await import('../alerts/dialog/defaults');
const { isPrefillArgs } = await import('../alerts/dialog/open');
const { schemasFor } = await import('./tools');

const ctx = (o: Partial<AlertContext> = {}): AlertContext => ({
  symbol: 'AAPL',
  interval: '1D',
  prepost: false,
  chartType: 'candles',
  decimals: 2,
  indicators: [],
  paneOf: () => 'main',
  indicatorValue: () => undefined,
  drawings: [],
  scaleOf: () => 'linear',
  lastPrice: (s) => (s === 'AAPL' ? 190.12 : undefined),
  lastBar: null,
  ...o,
});
const errs = (args: Record<string, unknown>, c = ctx()) =>
  buildProposal(args, c).errors.join(' | ');

describe('buildProposal', () => {
  it('price crossing a level, defaults from the chart', () => {
    const p = buildProposal({ op: 'crossingUp', right: 200 }, ctx());
    expect(p.errors).toEqual([]);
    expect(p.alert).toMatchObject({
      symbol: 'AAPL',
      interval: '1D',
      prepost: false,
      status: 'active',
      spec: {
        left: { kind: 'price', field: 'close' },
        condition: { op: 'crossingUp', right: { kind: 'value', value: 200 } },
        trigger: 'once',
      },
    });
    expect(p.alert!.name).toContain('AAPL');
    expect(p.condition).toContain('200');
    expect(p.form!.name).toBe(p.alert!.name);
  });

  it('indicator against a level, without the indicator being on the chart', () => {
    const p = buildProposal(
      {
        left: { type: 'indicator', indicator: 'RSI', inputs: { length: 14 } },
        op: 'crossingDown',
        right: 30,
        interval: '1h',
        trigger: 'oncePerBarClose',
      },
      ctx(),
    );
    expect(p.errors).toEqual([]);
    const left = p.alert!.spec.left;
    expect(left.kind).toBe('indicator');
    if (left.kind === 'indicator') {
      expect(left.ref.outputId).toBe('rsi');
      expect(left.ref.instances[0]).toMatchObject({ type: 'rsi', inputs: { length: 14 } });
    }
    expect(p.alert!.interval).toBe('1h');
    expect(p.alert!.spec.trigger).toBe('oncePerBarClose');
  });

  it('price against an indicator (close crosses its 50-bar average)', () => {
    const p = buildProposal(
      { op: 'crossingUp', right: { type: 'indicator', indicator: 'sma', inputs: { length: 50 } } },
      ctx(),
    );
    expect(p.errors).toEqual([]);
    expect(p.alert!.spec.condition).toMatchObject({
      op: 'crossingUp',
      right: { kind: 'indicator' },
    });
  });

  it('moving and channel conditions', () => {
    const m = buildProposal({ op: 'movingDownPercent', amount: 5, bars: 3 }, ctx());
    expect(m.errors).toEqual([]);
    expect(m.alert!.spec.condition).toMatchObject({ op: 'movingDownPercent', amount: 5, bars: 3 });
    const c = buildProposal({ op: 'exitingChannel', upper: 200, lower: 180 }, ctx());
    expect(c.errors).toEqual([]);
    expect(c.alert!.spec.condition).toMatchObject({ op: 'exitingChannel' });
  });

  it('other symbols take price operands only', () => {
    expect(buildProposal({ symbol: 'msft', op: 'greater', right: 450 }, ctx()).alert?.symbol).toBe(
      'MSFT',
    );
    expect(
      errs({
        symbol: 'MSFT',
        left: { type: 'indicator', indicator: 'rsi' },
        op: 'greater',
        right: 70,
      }),
    ).toContain("chart's symbol");
  });

  it('reports indicator problems in words', () => {
    expect(
      errs({ left: { type: 'indicator', indicator: 'nonsense' }, op: 'greater', right: 1 }),
    ).toContain('search_indicators');
    expect(
      errs({
        left: { type: 'indicator', indicator: 'rsi', output: 'zzz' },
        op: 'greater',
        right: 1,
      }),
    ).toContain('plots: ');
    expect(
      errs({
        left: { type: 'indicator', indicator: 'rsi', inputs: { bogus: 1 } },
        op: 'greater',
        right: 1,
      }),
    ).toContain('unknown input "bogus"');
    expect(
      errs({ left: { type: 'indicator', indicator: 'swing-fib' }, op: 'greater', right: 1 }),
    ).toMatch(/repaints|unknown indicator|no plot/);
  });

  it('reports missing and invalid pieces', () => {
    expect(errs({ op: 'bogus' })).toContain('op must be one of');
    expect(errs({ op: 'crossing' })).toContain('needs "right"');
    expect(errs({ op: 'movingUp', bars: 3 })).toContain('needs "amount"');
    expect(errs({ op: 'movingUp', amount: 1 })).toContain('needs "bars"');
    expect(errs({ op: 'enteringChannel', upper: 10 })).toContain('lower');
    expect(errs({ op: 'crossing', right: 5, trigger: 'sometimes' })).toContain('trigger must be');
    expect(errs({ op: 'crossing', right: 5, expires_in_days: 400 })).toContain('expires_in_days');
    expect(errs({ op: 'crossing', right: 5, left: 'close' })).toContain('left must be');
    expect(errs({ op: 'crossing', right: { type: 'price', field: 'weird' } })).toContain(
      'price field',
    );
  });

  it('goes through the same validation as the dialog', () => {
    expect(errs({ op: 'crossing', right: 5, interval: 'daily' })).toContain('interval');
    expect(errs({ op: 'movingUp', amount: 1, bars: 2.5 })).toContain('whole number');
  });

  it('sets a name and expiry when given', () => {
    const p = buildProposal({ op: 'less', right: 100, name: 'Floor', expires_in_days: 30 }, ctx());
    expect(p.alert!.name).toBe('Floor');
    const days = (Date.parse(p.alert!.expiresAt!) - Date.now()) / 86_400_000;
    expect(days).toBeGreaterThan(29.9);
    expect(days).toBeLessThan(30.1);
  });
});

describe('propose_alert tool', () => {
  it('carries the form and a description', () => {
    live.ctx = ctx();
    const r = proposeAlertTool({ op: 'crossingUp', right: 200 });
    expect(r.ok).toBe(true);
    expect(r.alertForm?.symbol).toBe('AAPL');
    expect(r.summary).toMatch(/^Proposed alert: AAPL/);
    const body = JSON.parse(r.content);
    expect(body).toMatchObject({ proposed: true, symbol: 'AAPL', lastPrice: 190.12 });
    expect(body.note).toContain('not a recommendation');
  });

  it('fails with the problems', () => {
    live.ctx = ctx();
    const r = proposeAlertTool({ op: 'crossing' });
    expect(r.ok).toBe(false);
    expect(r.alertForm).toBeUndefined();
    expect(JSON.parse(r.content).error).toContain('needs "right"');
  });

  it('is offered from Standard up, read-only', () => {
    const names = (tier: 'basic' | 'standard' | 'full', draw: boolean) =>
      schemasFor(tier, draw).map((t) => t.function.name);
    expect(names('basic', true)).not.toContain('propose_alert');
    expect(names('standard', false)).toContain('propose_alert');
    expect(names('full', false)).toContain('propose_alert');
  });
});

describe('dialog prefill', () => {
  it('opens the dialog with the proposal and the symbol fixed', () => {
    const c = ctx();
    const p = buildProposal({ op: 'crossingUp', right: 200, name: 'Break' }, c);
    const args = { prefill: p.form! };
    expect(isPrefillArgs(args)).toBe(true);
    expect(isPrefillArgs({ symbol: 'AAPL' })).toBe(false);
    const f = initialForm(args, c, () => undefined);
    expect(f).toMatchObject({ name: 'Break', symbol: 'AAPL', op: 'crossingUp', status: 'active' });
    expect(f!.notify).not.toBe(p.form!.notify);
  });
});
