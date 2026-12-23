import { beforeEach, describe, expect, it } from 'vitest';

import { MAX_LEGS, MAX_SAVED, parseStored, selectDraft, useStrategies } from './store';

const call = {
  kind: 'call',
  qty: 1,
  strike: 100,
  expiry: '2026-12-18',
  premium: 2,
  iv: 0.3,
} as const;

beforeEach(() => {
  useStrategies.setState({ drafts: {}, saved: [], rate: 0.04 });
});

describe('strategy store', () => {
  it('keeps one draft per symbol, case-insensitively', () => {
    const s = useStrategies.getState();
    s.addLeg('aapl', call);
    s.addLeg('AAPL', { ...call, qty: -1, strike: 110 });
    s.addLeg('MSFT', call);
    expect(selectDraft('AAPL')(useStrategies.getState())?.legs).toHaveLength(2);
    expect(selectDraft('MSFT')(useStrategies.getState())?.legs).toHaveLength(1);
    expect(selectDraft('TSLA')(useStrategies.getState())).toBeNull();
  });

  it('edits, removes and clears legs and sets the multiplier and rate', () => {
    const s = useStrategies.getState();
    const leg = s.addLeg('AAPL', call)!;
    s.updateLeg('AAPL', leg.id, { premium: 3.5 });
    s.setMultiplier('AAPL', 10);
    s.setMultiplier('AAPL', -2);
    s.setRate(0.05);
    s.setRate(Number.NaN);
    const d = selectDraft('AAPL')(useStrategies.getState());
    expect(d?.legs[0]?.premium).toBe(3.5);
    expect(d?.multiplier).toBe(10);
    expect(useStrategies.getState().rate).toBe(0.05);
    s.removeLeg('AAPL', leg.id);
    expect(selectDraft('AAPL')(useStrategies.getState())?.legs).toHaveLength(0);
    s.clear('AAPL');
    expect(selectDraft('AAPL')(useStrategies.getState())).toBeNull();
  });

  it('saves a copy, loads it back as the draft with fresh ids, renames and deletes', () => {
    const s = useStrategies.getState();
    s.addLeg('AAPL', call);
    expect(s.save('AAPL', '  My spread ')?.strategy.name).toBe('My spread');
    s.clear('AAPL');
    const id = useStrategies.getState().saved[0]!.id;
    const loaded = useStrategies.getState().load(id);
    expect(loaded?.legs).toHaveLength(1);
    expect(loaded?.legs[0]?.id).not.toBe(useStrategies.getState().saved[0]?.legs[0]?.id);
    expect(selectDraft('AAPL')(useStrategies.getState())?.legs).toHaveLength(1);
    useStrategies.getState().rename(id, 'Renamed');
    expect(useStrategies.getState().saved[0]?.name).toBe('Renamed');
    useStrategies.getState().deleteSaved(id);
    expect(useStrategies.getState().saved).toEqual([]);
  });

  it('does not save an empty draft', () => {
    expect(useStrategies.getState().save('AAPL', 'x')).toBeNull();
  });

  it('caps saved strategies at 50, dropping the oldest and reporting it', () => {
    const s = useStrategies.getState();
    s.addLeg('AAPL', call);
    for (let i = 0; i < MAX_SAVED; i++) expect(s.save('AAPL', `s${i}`)?.dropped).toBe(false);
    expect(useStrategies.getState().saved).toHaveLength(MAX_SAVED);
    expect(s.save('AAPL', 'newest')?.dropped).toBe(true);
    const saved = useStrategies.getState().saved;
    expect(saved).toHaveLength(MAX_SAVED);
    expect(saved[0]?.name).toBe('s1');
    expect(saved.at(-1)?.name).toBe('newest');
  });

  it('rejects invalid legs and ignores invalid updates', () => {
    const s = useStrategies.getState();
    expect(s.addLeg('AAPL', { ...call, qty: 0 })).toBeNull();
    expect(s.addLeg('AAPL', { ...call, premium: -1 })).toBeNull();
    expect(s.addLeg('AAPL', { ...call, strike: -5 })).toBeNull();
    expect(s.addLeg('AAPL', { ...call, expiry: 'soon' })).toBeNull();
    expect(selectDraft('AAPL')(useStrategies.getState())).toBeNull();
    const leg = s.addLeg('AAPL', call)!;
    s.updateLeg('AAPL', leg.id, { qty: Number.NaN });
    s.updateLeg('AAPL', leg.id, { premium: -3 });
    expect(selectDraft('AAPL')(useStrategies.getState())?.legs[0]).toMatchObject({
      qty: 1,
      premium: 2,
    });
    s.updateLeg('AAPL', leg.id, { iv: undefined });
    expect(selectDraft('AAPL')(useStrategies.getState())?.legs[0]).not.toHaveProperty('iv');
  });

  it('refuses a leg past the 40-leg cap and filters setLegs', () => {
    const s = useStrategies.getState();
    for (let i = 0; i < MAX_LEGS; i++) expect(s.addLeg('AAPL', call)).not.toBeNull();
    expect(s.addLeg('AAPL', call)).toBeNull();
    s.setLegs('AAPL', [
      { ...call, id: 'a' },
      { ...call, id: 'a' },
      { ...call, id: 'b', qty: 0 },
    ]);
    expect(selectDraft('AAPL')(useStrategies.getState())?.legs.map((l) => l.id)).toEqual(['a']);
  });

  it('round-trips the persisted fields through JSON and the stored-data parser', () => {
    const s = useStrategies.getState();
    s.addLeg('AAPL', call);
    s.save('AAPL', 'keep');
    s.setRate(0.03);
    const { drafts, saved, rate } = useStrategies.getState();
    const back = parseStored(JSON.parse(JSON.stringify({ drafts, saved, rate })));
    expect(back.rate).toBe(0.03);
    expect(back.saved).toEqual(saved);
    expect(back.drafts).toEqual(drafts);
  });

  it('ignores invalid stored data', () => {
    expect(parseStored('nope')).toEqual({});
    const out = parseStored({
      rate: 9,
      saved: [{ id: 'x' }, 7],
      drafts: {
        aapl: {
          id: 'd',
          name: '',
          symbol: 'AAPL',
          legs: [
            { id: 'l', kind: 'call' },
            { ...call, id: 'ok' },
          ],
        },
      },
    });
    expect(out.rate).toBeUndefined();
    expect(out.saved).toEqual([]);
    expect(out.drafts?.AAPL?.legs.map((l) => l.id)).toEqual(['ok']);
    const dup = parseStored({
      drafts: {
        A: {
          id: 'd',
          name: '',
          symbol: 'A',
          legs: [
            { ...call, id: 'x' },
            { ...call, id: 'x' },
          ],
        },
      },
    });
    expect(dup.drafts?.A?.legs).toHaveLength(1);
    expect(out.drafts?.AAPL?.multiplier).toBe(100);
  });
});
