import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { OptionContract, OptionsResponse } from '../api';

vi.mock('../../ui/Toast', () => ({ toast: () => 0, actionToast: () => 0 }));

import { Builder, SummaryChips } from './Builder';
import { PayoffChart } from './PayoffChart';
import { midOf, quotePatch } from './quotes';
import { useStrategies } from './store';
import type { Leg, PricingEnv, Strategy } from './types';

const contract = (strike: number, o: Partial<OptionContract> = {}): OptionContract => ({
  contract: `AAA${strike}`,
  strike,
  last: null,
  bid: 4.9,
  ask: 5.1,
  change: null,
  volume: null,
  openInterest: null,
  iv: 0.25,
  itm: false,
  ...o,
});

const chain: OptionsResponse = {
  symbol: 'AAA',
  currency: 'USD',
  spot: 100,
  expiries: ['2027-06-18'],
  expiry: '2027-06-18',
  calls: [contract(95), contract(100), contract(105)],
  puts: [contract(95), contract(100), contract(105)],
  summary: {
    daysToExpiry: 180,
    atmStrike: 100,
    atmIv: 0.25,
    expectedMove: 8,
    expectedMovePct: 8,
    upper: 108,
    lower: 92,
    straddle: 10,
    putCallVolume: 1,
    putCallOi: 1,
  },
};

const leg = (o: Partial<Leg>): Leg => ({
  id: 'l1',
  kind: 'call',
  qty: 1,
  strike: 100,
  expiry: '2027-06-18',
  premium: 5,
  iv: 0.25,
  ...o,
});
const strat = (legs: Leg[]): Strategy => ({
  id: 's',
  name: '',
  symbol: 'AAA',
  legs,
  multiplier: 100,
  createdAt: 0,
  updatedAt: 0,
});
const env: PricingEnv = { spot: 100, rate: 0.04, now: Math.floor(Date.now() / 1000) };

/** Server rendering reads zustand's initial state, so a change must reach it as well. */
function seed(drafts: Record<string, Strategy>) {
  useStrategies.setState({ drafts });
  Object.assign(useStrategies.getInitialState(), { drafts });
}

beforeEach(() => seed({}));

describe('midOf', () => {
  it('uses the mid, then the last trade, then nothing', () => {
    expect(midOf(contract(1, { bid: 1, ask: 2 }))).toBe(1.5);
    expect(midOf(contract(1, { bid: 0, ask: 2, last: 1.2 }))).toBe(1.2);
    expect(midOf(contract(1, { bid: null, ask: null, last: null }))).toBeNull();
  });
});

describe('quotePatch', () => {
  it('takes the mid and iv, or zeroes the premium and clears the iv without a quote', () => {
    expect(quotePatch(contract(1, { bid: 1, ask: 2, iv: 0.3 }))).toEqual({ premium: 1.5, iv: 0.3 });
    expect(quotePatch(contract(1, { bid: null, ask: null, last: null }))).toEqual({
      premium: 0,
      iv: undefined,
    });
  });
});

describe('Builder', () => {
  it('shows the empty state with the strategy menu when there are no legs', () => {
    const html = renderToStaticMarkup(<Builder symbol="AAA" data={chain} />);
    expect(html).toContain('data-testid="opt-sb-empty"');
    expect(html).toContain('No legs yet');
    expect(html).toContain('Iron condor');
    expect(html).toContain('data-testid="opt-sb-template"');
    expect(html).toContain('Calendar call spread');
    expect(html).not.toContain('opt-sb-summary');
  });

  it('marks a leg without a quote', () => {
    seed({ AAA: strat([leg({ premium: 0 })]) });
    const html = renderToStaticMarkup(<Builder symbol="AAA" data={chain} />);
    expect(html).toContain('data-testid="opt-sb-noquote"');
  });

  it('disables Add stock without a spot price', () => {
    const html = renderToStaticMarkup(<Builder symbol="AAA" data={{ ...chain, spot: null }} />);
    expect(html).toMatch(/<button[^>]*data-testid="opt-sb-add-stock"[^>]*disabled/);
  });

  it('renders the legs, summary figures and payoff chart for a long call', () => {
    seed({ AAA: strat([leg({})]) });
    const html = renderToStaticMarkup(<Builder symbol="AAA" data={chain} />);
    expect(html).toContain('data-testid="opt-sb-legs"');
    expect(html).toContain('data-testid="opt-sb-leg"');
    expect(html).toContain('data-testid="opt-sb-summary"');
    expect(html).toContain('You pay');
    expect(html).toContain('>$500<');
    expect(html).toContain('Unlimited');
    expect(html).toContain('data-testid="opt-payoff"');
    expect(html).toContain('data-testid="opt-sb-slider"');
    expect(html).toContain('data-testid="opt-sb-multiplier"');
    expect(html).toContain('data-testid="opt-sb-rate"');
  });
});

describe('SummaryChips', () => {
  it('long call: unlimited profit, finite loss, one breakeven', () => {
    const html = renderToStaticMarkup(
      <SummaryChips strategy={strat([leg({})])} env={env} vol={0.25} />,
    );
    expect(html).toMatch(/opt-sb-maxProfit[^]*?Unlimited/);
    expect(html).not.toMatch(/opt-sb-maxLoss[^]*?Unlimited[^]*?opt-sb-breakevens/);
    expect(html).toContain('105.00');
  });

  it('labels a zero cost Even', () => {
    const html = renderToStaticMarkup(
      <SummaryChips strategy={strat([leg({ premium: 0 })])} env={env} vol={0.25} />,
    );
    expect(html).toContain('Even');
  });

  it('shows the most to make and to lose as plain amounts', () => {
    const html = renderToStaticMarkup(
      <SummaryChips strategy={strat([leg({ kind: 'put', strike: 100 })])} env={env} vol={0.25} />,
    );
    expect(html).toMatch(/opt-sb-maxLoss[^]*?<dd>500</);
    expect(html).toMatch(/opt-sb-maxProfit[^]*?<dd>9,500</);
  });

  it('short call: unlimited loss and a net credit', () => {
    const html = renderToStaticMarkup(
      <SummaryChips strategy={strat([leg({ qty: -1 })])} env={env} vol={0.25} />,
    );
    expect(html).toContain('You receive');
    expect(html).toMatch(/opt-sb-maxLoss[^]*?Unlimited/);
  });

  it('marks multi-expiry figures as approximate and shows a dash without a volatility', () => {
    const html = renderToStaticMarkup(
      <SummaryChips
        strategy={strat([
          leg({ qty: -1, expiry: '2027-03-19' }),
          leg({ id: 'l2', expiry: '2027-06-18' }),
        ])}
        env={env}
        vol={null}
      />,
    );
    expect(html).toContain('title="approx."');
    expect(html).toMatch(/opt-sb-pop[^]*?>—</);
  });
});

describe('PayoffChart', () => {
  it('draws expiry and today curves, zero line, spot and breakeven ticks', () => {
    const html = renderToStaticMarkup(
      <PayoffChart
        strategy={strat([leg({})])}
        env={env}
        range={[70, 130]}
        expirySec={env.now + 86_400 * 180}
        sliderSec={null}
        breakevens={[105]}
      />,
    );
    for (const id of ['expiry', 'today', 'zero', 'spot', 'be', 'tint'])
      expect(html).toContain(`data-testid="opt-pay-${id}"`);
    expect(html).not.toContain('opt-pay-slider');
    expect(html).toContain('data-testid="opt-pay-readout"');
    expect(html).toContain('At expiry:');
  });

  it('adds the slider-date curve when a date is chosen', () => {
    const html = renderToStaticMarkup(
      <PayoffChart
        strategy={strat([leg({})])}
        env={env}
        range={[70, 130]}
        expirySec={env.now + 86_400 * 180}
        sliderSec={env.now + 86_400 * 30}
        sliderDays={30}
        breakevens={[]}
      />,
    );
    expect(html).toContain('data-testid="opt-pay-slider"');
    expect(html).toContain('In 30 days');
  });
});
