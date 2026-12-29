import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { FULL_CAPABILITIES, type Capabilities } from '../api/provider';
import type { OptionContract, OptionsResponse } from './api';
import { buildRows } from './chain';

const provider = vi.hoisted(() => ({ caps: null as Capabilities | null }));
vi.mock('../api/provider', async (orig) => {
  const actual = await orig<typeof import('../api/provider')>();
  return {
    ...actual,
    useCapabilities: () => provider.caps ?? actual.FULL_CAPABILITIES,
    useProviderName: () => 'Yahoo',
  };
});

const warm = vi.hoisted(() => ({ hit: undefined as unknown }));
vi.mock('./api', async (orig) => {
  const actual = await orig<typeof import('./api')>();
  return { ...actual, cachedOptions: () => warm.hit as OptionsResponse | undefined };
});

import { ChainTable } from './ChainTable';
import { OptionsPanel, SummaryStrip } from './OptionsPanel';
import { useOptionsPrefs } from './prefs';
import { SmileChart } from './SmileChart';

const contract = (strike: number, o: Partial<OptionContract> = {}): OptionContract => ({
  contract: `AAA${strike}`,
  strike,
  last: null,
  bid: null,
  ask: null,
  change: null,
  volume: null,
  openInterest: null,
  iv: null,
  itm: false,
  ...o,
});

const calls = [
  contract(90, {
    bid: 11.1,
    ask: 11.4,
    last: 11.25,
    iv: 0.3,
    volume: 1200,
    openInterest: 5000,
    itm: true,
  }),
  contract(100, { bid: 4.9, ask: 5.1, last: null, iv: 0.25, volume: 80, openInterest: 900 }),
  contract(110, { bid: 1.2, ask: 1.3, iv: 0.28 }),
];
const puts = [
  contract(90, { bid: 0.4, ask: 0.5, iv: 0.32 }),
  contract(100, { bid: 4.8, ask: 5.0, iv: 0.26 }),
  contract(110, { bid: 10.0, ask: 10.3, iv: 0.005, itm: true }),
];

const res: OptionsResponse = {
  symbol: 'AAPL',
  currency: 'USD',
  spot: 102,
  expiries: ['2026-12-19', '2027-01-15'],
  expiry: '2026-12-19',
  calls,
  puts,
  summary: {
    daysToExpiry: 18,
    atmStrike: 100,
    atmIv: 0.2534,
    expectedMove: 6.12,
    expectedMovePct: 4.2,
    upper: 108.12,
    lower: 95.88,
    straddle: 9.9,
    putCallVolume: 0.82,
    putCallOi: 1.1,
  },
};

const DEFAULTS = {
  cols: 'quotes',
  smile: false,
  side: 'both',
  showMove: false,
  pick: null,
} as const;

/** Server rendering reads zustand's initial state, so a change must reach it as well. */
function setPrefs(patch: Partial<ReturnType<typeof useOptionsPrefs.getState>>) {
  useOptionsPrefs.setState(patch);
  Object.assign(useOptionsPrefs.getInitialState(), patch);
}

beforeEach(() => {
  provider.caps = null;
  warm.hit = undefined;
  setPrefs(DEFAULTS);
});

describe('OptionsPanel', () => {
  it('shows a loading state', () => {
    const html = renderToStaticMarkup(<OptionsPanel />);
    expect(html).toContain('data-testid="opt-panel"');
    expect(html).toContain('aria-busy="true"');
  });

  it('says the provider does not offer options and shows no controls', () => {
    provider.caps = { ...FULL_CAPABILITIES, options: false };
    const html = renderToStaticMarkup(<OptionsPanel />);
    expect(html).toContain('data-testid="opt-unsupported"');
    expect(html).toContain('Yahoo does not offer options');
    expect(html).not.toContain('aria-busy');
    expect(html).not.toContain('opt-expiry');
  });

  it('renders a warm chain: expiry strip, summary, chain and payoff side', () => {
    warm.hit = res;
    const html = renderToStaticMarkup(<OptionsPanel />);
    expect(html).toContain('data-testid="opt-expiry-2026-12-19"');
    expect(html).toContain('data-testid="opt-expiry-2027-01-15"');
    // Only the loaded chain's expiry carries its expected move.
    expect(html.match(/>±4\.2%</g)).toHaveLength(1);
    expect(html).toContain('data-testid="opt-builder"');
    expect(html).toContain('data-testid="opt-chain"');
    expect(html).toContain('data-testid="opt-sum-atmIv"');
    expect(html).toContain('>25.3%<');
    expect(html).toContain('>±6.12 (4.2%)<');
    expect(html).toContain('>95.88 – 108.12<');
    expect(html).toContain('>9.90<');
    expect(html).toContain('>0.82<');
    expect(html).toContain('>1.10<');
    expect(html).toMatch(/aria-pressed="false"[^>]*data-testid="opt-show-move"/);
    expect(html).not.toContain('aria-busy="true"');
  });

  it('shows the switch on and the IV smile block open from the prefs', () => {
    warm.hit = res;
    setPrefs({ smile: true, showMove: true });
    const html = renderToStaticMarkup(<OptionsPanel />);
    expect(html).toMatch(/aria-pressed="true"[^>]*data-testid="opt-show-move"/);
    expect(html).toContain('data-testid="opt-smile"');
    expect(html).toContain('data-testid="opt-chain"');
  });

  it('says so when the expiry lists no contracts', () => {
    warm.hit = { ...res, calls: [], puts: [] };
    expect(renderToStaticMarkup(<OptionsPanel />)).toContain('data-testid="opt-empty"');
  });
});

describe('SummaryStrip', () => {
  it('shows missing figures as em dashes', () => {
    const html = renderToStaticMarkup(
      <SummaryStrip
        summary={{
          ...res.summary,
          atmIv: null,
          expectedMove: null,
          expectedMovePct: null,
          upper: null,
          straddle: null,
          putCallOi: null,
        }}
      />,
    );
    expect((html.match(/>—</g) ?? []).length).toBe(5);
  });
});

describe('ChainTable', () => {
  const rows = buildRows(calls, puts);
  const html = renderToStaticMarkup(<ChainTable rows={rows} spot={102} currency="USD" />);

  it('lays out calls, strike and puts with the strikes ascending', () => {
    expect(html).toContain('>Prices in USD<');
    expect(html.indexOf('opt-row-90')).toBeLessThan(html.indexOf('opt-row-100'));
    expect(html.indexOf('>Call bid<')).toBeLessThan(html.indexOf('>Put bid<'));
    expect(html).toContain('>5,000<');
  });

  it('offers volume and open interest, or IV and last, as other column sets', () => {
    const activity = renderToStaticMarkup(<ChainTable rows={rows} spot={102} cols="activity" />);
    expect(activity).toContain('>1,200<');
    expect(activity).not.toContain('opt-call-bid');
    const last = renderToStaticMarkup(<ChainTable rows={rows} spot={102} cols="last" />);
    expect(last).toContain('>11.25<');
    expect(last).toContain('>30.0%<');
  });

  it('shows missing numbers as an em dash that cannot be clicked', () => {
    expect(html).toContain('data-testid="opt-call-oi">—<');
    const blank = renderToStaticMarkup(
      <ChainTable rows={buildRows([contract(100)], [])} spot={100} onPick={() => undefined} />,
    );
    expect(blank).toContain('data-testid="opt-call-bid">—<');
    expect(blank).not.toContain('<button');
  });

  it('marks the strikes of the strategy and tints the expected move', () => {
    const marked = renderToStaticMarkup(
      <ChainTable
        rows={rows}
        spot={102}
        marked={new Set([110])}
        move={{ lower: 95, upper: 108 }}
      />,
    );
    expect(marked.match(/data-testid="opt-mark"/g)).toHaveLength(1);
    expect(marked).toMatch(/class="opt-row atm in-move"/);
  });

  it('shades in-the-money cells', () => {
    expect(html).toContain('class="opt-call itm"');
    expect(html).toContain('class="opt-put itm"');
  });

  it('marks the strike nearest the spot and puts the spot divider after it', () => {
    expect(html).toMatch(/class="opt-row atm"[^>]*data-testid="opt-row-100"/);
    expect((html.match(/opt-row atm/g) ?? []).length).toBe(1);
    expect(html.indexOf('opt-row-100')).toBeLessThan(html.indexOf('data-testid="opt-spot"'));
    expect(html.indexOf('data-testid="opt-spot"')).toBeLessThan(html.indexOf('opt-row-110'));
    expect(html).toContain('>Spot 102.00<');
  });

  it('puts the divider at the end when the spot is above every strike', () => {
    const top = renderToStaticMarkup(<ChainTable rows={rows} spot={150} />);
    expect(top.indexOf('opt-row-110')).toBeLessThan(top.indexOf('data-testid="opt-spot"'));
  });

  it('has no divider without a spot', () => {
    expect(renderToStaticMarkup(<ChainTable rows={rows} spot={null} />)).not.toContain('opt-spot');
  });

  it('can show only one side', () => {
    const only = renderToStaticMarkup(<ChainTable rows={rows} spot={102} side="calls" />);
    expect(only).toContain('opt-call-bid');
    expect(only).not.toContain('opt-put-bid');
    expect(only).not.toContain('>Put bid<');
  });
});

describe('SmileChart', () => {
  it('draws both lines, a spot marker and labelled low, ATM and high values', () => {
    const html = renderToStaticMarkup(<SmileChart calls={calls} puts={puts} spot={102} />);
    expect(html).toContain('data-testid="opt-smile-calls"');
    expect(html).toContain('data-testid="opt-smile-puts"');
    expect(html).toContain('data-testid="opt-smile-spot"');
    expect(html).toContain('>Low 25.0% at 100<');
    expect(html).toContain('>ATM 25.0% at 100<');
    expect(html).toContain('>High 32.0% at 90<');
    expect(html).toContain('Puts 90: IV 32.0%');
  });

  it('ignores IV under 1% and leaves the spot marker out beyond the strikes', () => {
    const html = renderToStaticMarkup(<SmileChart calls={calls} puts={puts} spot={200} />);
    expect(html).not.toContain('Puts 110');
    expect(html).not.toContain('opt-smile-spot');
  });

  it('says so without a live quote', () => {
    const html = renderToStaticMarkup(
      <SmileChart calls={[contract(100)]} puts={[contract(100, { iv: 0.001 })]} spot={100} />,
    );
    expect(html).toContain('data-testid="opt-smile-empty"');
  });
});

describe('ChainTable leg picking', () => {
  const rows = buildRows(calls, puts);

  it('is plain text without a pick handler', () => {
    expect(renderToStaticMarkup(<ChainTable rows={rows} spot={102} />)).not.toContain(
      'role="button"',
    );
  });

  it('makes bid and ask cells with a quote keyboard-operable buttons', () => {
    const html = renderToStaticMarkup(
      <ChainTable rows={rows} spot={102} onPick={() => undefined} />,
    );
    expect(html).toMatch(/class="opt-pick-btn" aria-label="Sell the 90 call at 11.10"/);
    expect(html).toContain('aria-label="Buy the 100 put at 5.00"');
    // 6 contracts x (bid + ask); open interest stays plain.
    expect((html.match(/class="opt-pick-btn"/g) ?? []).length).toBe(12);
    expect(html).not.toContain('role="button"');
  });
});
