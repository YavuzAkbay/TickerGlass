import { beforeEach, describe, expect, it } from 'vitest';
import { MAX_REMEMBERED, useFlowPrefs } from './store';

beforeEach(() => useFlowPrefs.setState({ view: 'book', steps: {}, minSizes: {} }));

describe('order flow preferences', () => {
  it('keeps the view, and step and size per symbol', () => {
    const s = useFlowPrefs.getState();
    s.setView('trades');
    s.setStep('BTC-USD', 10);
    s.setStep('ETH-USD', 1);
    s.setMinSize('BTC-USD', 0.5);
    expect(useFlowPrefs.getState()).toMatchObject({
      view: 'trades',
      steps: { 'BTC-USD': 10, 'ETH-USD': 1 },
      minSizes: { 'BTC-USD': 0.5 },
    });
  });

  it('forgets an automatic step and a zero size', () => {
    const s = useFlowPrefs.getState();
    s.setStep('BTC-USD', 10);
    s.setStep('BTC-USD', null);
    s.setMinSize('BTC-USD', 1);
    s.setMinSize('BTC-USD', 0);
    expect(useFlowPrefs.getState()).toMatchObject({ steps: {}, minSizes: {} });
  });

  it('keeps a bounded number of symbols', () => {
    for (let i = 0; i <= MAX_REMEMBERED; i++) useFlowPrefs.getState().setStep(`S${i}`, 1);
    const keys = Object.keys(useFlowPrefs.getState().steps);
    expect(keys).toHaveLength(MAX_REMEMBERED);
    expect(keys).not.toContain('S0');
  });
});
