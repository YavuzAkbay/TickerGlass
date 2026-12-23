import { describe, expect, it } from 'vitest';
import { computeJournalStats, holdBucket, NO_JOURNAL, type JournalEntryLike } from './journalStats';
import { buy, sell } from './testUtil';

/** Local noon of 2024-01-<day> (1 Jan 2024 is a Monday). */
const L = (day: number) => new Date(2024, 0, day, 12).toISOString();

let n = 0;
const entry = (o: Partial<JournalEntryLike> = {}): JournalEntryLike => ({
  id: `e${++n}`,
  transactionId: null,
  symbol: null,
  setup: null,
  tags: [],
  stop: null,
  rMultiple: null,
  status: null,
  side: null,
  ...o,
});

describe('computeJournalStats', () => {
  it('groups closed lots by the opening buy and scores closed trades', () => {
    const b = buy(L(1), 'A', 10, 100);
    const txs = [b, sell(L(3), 'A', 4, 110), sell(L(5), 'A', 6, 120)];
    const s = computeJournalStats(
      txs,
      [entry({ transactionId: b.id, setup: 'Breakout', stop: 95 })],
      {
        scope: 'journaled',
      },
    );
    expect(s.trades).toHaveLength(1);
    expect(s.trades[0]!.pnl).toBeCloseTo(160, 9);
    expect(s.trades[0]!.r).toBeCloseTo(160 / 50, 9);
    // 4 sh held 2 d, 6 sh held 4 d
    expect(s.trades[0]!.holdDays).toBeCloseTo((4 * 2 + 6 * 4) / 10, 9);
    expect(s.trades[0]!.closeTime).toBe(L(5));
    expect(s.bySetup[0]!.key).toBe('Breakout');
    expect(s.overall.winRate).toBe(1);
  });

  it('counts partial and open trades without scoring them', () => {
    const a = buy(L(1), 'A', 10, 100);
    const b = buy(L(1), 'B', 10, 100);
    const c = buy(L(1), 'C', 10, 100);
    const s = computeJournalStats(
      [a, b, c, sell(L(2), 'A', 5, 110), sell(L(2), 'B', 10, 110)],
      [
        entry({ transactionId: a.id }),
        entry({ transactionId: b.id }),
        entry({ transactionId: c.id, status: 'filled' }),
      ],
      { scope: 'journaled' },
    );
    expect(s.counts).toEqual({ closed: 1, partial: 1, open: 1 });
    expect(s.overall.n).toBe(1);
  });

  it('includes short entries only with a manual R and excludes cancelled', () => {
    const s = computeJournalStats(
      [],
      [
        entry({ side: 'short', rMultiple: 2, symbol: 'X' }),
        entry({ side: 'short', rMultiple: -1, symbol: 'Y' }),
        entry({ side: 'short' }),
        entry({ side: 'short', rMultiple: 3, status: 'cancelled' }),
      ],
      { scope: 'journaled' },
    );
    expect(s.overall.n).toBe(2);
    expect(s.overall.wins).toBe(1);
    expect(s.overall.totalPnl).toBeNull();
    expect(s.overall.avgHoldDays).toBeNull();
    expect(s.bySide[0]!.key).toBe('short');
    expect(s.discipline.cancelled).toBe(1);
    expect(s.byHold).toEqual([]);
  });

  it('puts unjournaled trades in "(no journal)" only with scope all', () => {
    const b = buy(L(1), 'A', 10, 100);
    const txs = [b, sell(L(2), 'A', 10, 90)];
    expect(computeJournalStats(txs, [], { scope: 'journaled' }).overall.n).toBe(0);
    const all = computeJournalStats(txs, [], { scope: 'all' });
    expect(all.bySetup.map((g) => g.key)).toEqual([NO_JOURNAL]);
    expect(all.overall.wins).toBe(0);
  });

  it('uses the local weekday of the buy', () => {
    const mon = buy(L(1), 'A', 1, 10);
    const sat = buy(L(6), 'B', 1, 10);
    const s = computeJournalStats([mon, sat, sell(L(8), 'A', 1, 11), sell(L(9), 'B', 1, 11)], [], {
      scope: 'all',
    });
    expect(s.byWeekday.map((g) => g.key)).toEqual(['Mon', 'weekend']);
  });

  it('buckets hold time', () => {
    expect(holdBucket(0.5)).toBe('≤ 1 d');
    expect(holdBucket(1)).toBe('≤ 1 d');
    expect(holdBucket(1.9)).toBe('2–5 d');
    expect(holdBucket(5)).toBe('2–5 d');
    expect(holdBucket(5.5)).toBe('6–20 d');
    expect(holdBucket(20)).toBe('6–20 d');
    expect(holdBucket(20.5)).toBe('21–60 d');
    expect(holdBucket(60)).toBe('21–60 d');
    expect(holdBucket(60.5)).toBe('> 60 d');
  });

  it('flags mixed currencies and falls back to R for profit factor', () => {
    const a = buy(L(1), 'A', 10, 100);
    const b = buy(L(1), 'B', 10, 100, 0, { currency: 'EUR' });
    const s = computeJournalStats(
      [a, b, sell(L(2), 'A', 10, 110), sell(L(2), 'B', 10, 95, 0, { currency: 'EUR' })],
      [entry({ transactionId: a.id, stop: 95 }), entry({ transactionId: b.id, stop: 95 })],
      { scope: 'journaled' },
    );
    expect(s.overall.mixedCurrency).toBe(true);
    expect(s.overall.totalPnl).toBeNull();
    expect(s.overall.pfBasis).toBe('r');
    // R: +2 and -1
    expect(s.overall.profitFactor).toBeCloseTo(2, 9);
    expect(s.overall.avgR).toBeCloseTo(0.5, 9);
  });

  it('flags small samples', () => {
    const b = buy(L(1), 'A', 1, 10);
    const s = computeJournalStats([b, sell(L(2), 'A', 1, 12)], [], { scope: 'all' });
    expect(s.overall.small).toBe(true);
  });

  it('counts discipline: stops, plans, over-loss, loss streak, hold of winners vs losers', () => {
    const t = [1, 2, 3, 4].map((i) => buy(L(i), 'A' + i, 10, 100));
    const txs = [
      ...t,
      sell(L(10), 'A1', 10, 120), // win, held 9
      sell(L(11), 'A2', 10, 90), // loss, -2R with stop 95
      sell(L(12), 'A3', 10, 90), // loss
      sell(L(13), 'A4', 10, 99), // loss
    ];
    const es = [
      entry({ transactionId: t[0]!.id, stop: 95 }),
      entry({ transactionId: t[1]!.id, stop: 95 }),
      entry({ transactionId: t[2]!.id, stop: 95 }),
      entry({ transactionId: t[3]!.id }),
      entry({ status: 'planned' }),
      entry({ status: 'cancelled' }),
    ];
    const s = computeJournalStats(txs, es, { scope: 'journaled' });
    const d = s.discipline;
    expect(d.entries).toBe(6);
    expect(d.withStop).toBe(3);
    expect(d.stopRate).toBeCloseTo(0.5, 9);
    expect([d.planned, d.cancelled]).toEqual([1, 1]);
    expect(d.overLoss).toBe(2);
    expect(d.maxLossStreak).toBe(3);
    expect(d.avgHoldWinners).toBeCloseTo(9, 9);
    expect(d.avgHoldLosers).toBeCloseTo((9 + 9 + 9) / 3, 9);
  });

  it('shares nothing between average-cost and fifo callers: lots are matched FIFO', () => {
    const a = buy(L(1), 'A', 5, 100);
    const b = buy(L(2), 'A', 5, 120);
    const s = computeJournalStats([a, b, sell(L(3), 'A', 5, 130)], [], { scope: 'all' });
    expect(s.trades).toHaveLength(1);
    expect(s.trades[0]!.id).toBe(a.id);
    expect(s.counts.partial).toBe(0);
  });

  it('marks an unbounded profit factor when there is no loss', () => {
    const b = buy(L(1), 'A', 10, 100);
    const s = computeJournalStats([b, sell(L(2), 'A', 10, 110)], [], { scope: 'all' });
    expect(s.overall.profitFactor).toBeNull();
    expect(s.overall.pfInfinite).toBe(true);
    const lossOnly = computeJournalStats([b, sell(L(2), 'A', 10, 90)], [], { scope: 'all' });
    expect(lossOnly.overall.pfInfinite).toBe(false);
    expect(lossOnly.overall.profitFactor).toBe(0);
  });

  it('picks one entry per buy: stop first, then oldest, then id; counts it once', () => {
    const b = buy(L(1), 'A', 10, 100);
    const txs = [b, sell(L(2), 'A', 10, 110)];
    const bare = entry({ id: 'a', transactionId: b.id, setup: 'Bare', createdAt: '2024-01-01' });
    const withStop = entry({
      id: 'z',
      transactionId: b.id,
      setup: 'Stop',
      stop: 95,
      createdAt: '2024-02-01',
    });
    const s = computeJournalStats(txs, [bare, withStop], { scope: 'journaled' });
    expect(s.trades).toHaveLength(1);
    expect(s.trades[0]!.setup).toBe('Stop');
    expect(s.discipline.entries).toBe(1);
    expect(s.discipline.withStop).toBe(1);
    const old = entry({ id: 'm', transactionId: b.id, setup: 'Old', createdAt: '2024-01-01' });
    const young = entry({ id: 'b', transactionId: b.id, setup: 'Young', createdAt: '2024-03-01' });
    expect(computeJournalStats(txs, [young, old], { scope: 'journaled' }).trades[0]!.setup).toBe(
      'Old',
    );
    // two filled entries on a still-open buy count as one open trade
    const o = buy(L(1), 'B', 5, 10);
    const open = computeJournalStats(
      [o],
      [
        entry({ transactionId: o.id, status: 'filled' }),
        entry({ transactionId: o.id, status: 'filled' }),
      ],
      { scope: 'journaled' },
    );
    expect(open.counts.open).toBe(1);
  });

  it('does not count an entry whose buy is gone as open', () => {
    const s = computeJournalStats([], [entry({ transactionId: 'deleted', status: 'filled' })], {
      scope: 'journaled',
    });
    expect(s.counts.open).toBe(0);
  });

  it('reports how many trades have a P&L when shorts are mixed in', () => {
    const b = buy(L(1), 'A', 10, 100);
    const s = computeJournalStats(
      [b, sell(L(2), 'A', 10, 110)],
      [
        entry({ transactionId: b.id }),
        entry({ side: 'short', rMultiple: 1, symbol: 'X' }),
        entry({ side: 'short', rMultiple: -1, symbol: 'Y' }),
      ],
      { scope: 'journaled' },
    );
    expect(s.overall.n).toBe(3);
    expect(s.overall.pnlN).toBe(1);
    expect(s.overall.totalPnl).toBeCloseTo(100, 9);
  });

  it('leaves planned shorts with an R override out of the scores', () => {
    const s = computeJournalStats(
      [],
      [
        entry({ side: 'short', rMultiple: 2, status: 'planned' }),
        entry({ side: 'short', rMultiple: 2, status: 'filled' }),
      ],
      { scope: 'journaled' },
    );
    expect(s.overall.n).toBe(1);
    expect(s.discipline.planned).toBe(1);
  });
});
