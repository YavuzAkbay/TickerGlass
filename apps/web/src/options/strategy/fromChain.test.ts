import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { OptionContract, OptionsResponse } from '../api';

vi.mock('../../ui/Toast', () => ({ toast: () => 0, actionToast: () => 0 }));

import { addLegFromChain } from '../OptionsPanel';
import { useOptionsPrefs } from '../prefs';
import { legFromCell, quoteOf } from './fromChain';
import { selectDraft, useStrategies } from './store';

const c = (o: Partial<OptionContract> = {}): OptionContract => ({
  contract: 'AAA100C',
  strike: 100,
  last: 5,
  bid: 4.9,
  ask: 5.1,
  change: null,
  volume: null,
  openInterest: null,
  iv: 0.25,
  itm: false,
  ...o,
});
const data = { symbol: 'AAA', expiry: '2026-12-19' } as OptionsResponse;

beforeEach(() => useStrategies.setState({ drafts: {}, saved: [] }));

describe('legFromCell', () => {
  it('sells one contract at the bid and buys one at the ask', () => {
    expect(legFromCell('call', c(), 'bid', '2026-12-19')).toEqual({
      kind: 'call',
      qty: -1,
      strike: 100,
      expiry: '2026-12-19',
      premium: 4.9,
      iv: 0.25,
    });
    expect(legFromCell('put', c(), 'ask', '2026-12-19')).toMatchObject({
      kind: 'put',
      qty: 1,
      premium: 5.1,
    });
  });

  it('needs a positive quote and an expiry, and leaves dead IV out', () => {
    expect(quoteOf(c({ bid: 0 }), 'bid')).toBeNull();
    expect(legFromCell('call', c({ ask: null }), 'ask', '2026-12-19')).toBeNull();
    expect(legFromCell('call', c(), 'ask', null)).toBeNull();
    expect(legFromCell('call', c({ iv: 0.005 }), 'ask', 'x')).not.toHaveProperty('iv');
  });
});

describe('addLegFromChain', () => {
  it('adds the leg to the symbol draft and the toast opens the builder tab', () => {
    useOptionsPrefs.setState({ tab: 'chain' });
    let open: (() => void) | undefined;
    const leg = addLegFromChain('AAA', data, 'call', c(), 'bid', (_m, o) => (open = o), {
      added: 'added',
      open: 'Open builder',
      full: 'full',
    });
    expect(leg?.qty).toBe(-1);
    expect(selectDraft('AAA')(useStrategies.getState())?.legs[0]).toMatchObject({
      kind: 'call',
      qty: -1,
      premium: 4.9,
      expiry: '2026-12-19',
    });
    open?.();
    expect(useOptionsPrefs.getState().tab).toBe('builder');
  });

  it('adds nothing without a quote', () => {
    const leg = addLegFromChain('AAA', data, 'call', c({ bid: null }), 'bid', () => undefined, {
      added: '',
      open: '',
      full: '',
    });
    expect(leg).toBeNull();
    expect(selectDraft('AAA')(useStrategies.getState())).toBeNull();
  });
});
