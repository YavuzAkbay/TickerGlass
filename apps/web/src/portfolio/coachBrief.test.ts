import { computeJournalStats, type JournalEntryLike } from '@tickerglass/portfolio';
import { describe, expect, it } from 'vitest';
import { coachBrief, MAX_BRIEF_CHARS, MAX_GROUP_ROWS } from './coachBrief';

const L = (day: number) => new Date(2024, 0, day, 12).toISOString();
let n = 0;
const tx = (kind: 'buy' | 'sell', day: number, symbol: string, price: number, id?: string) => ({
  id: id ?? `x${++n}`,
  kind,
  time: L(day),
  symbol,
  quantity: 10,
  price,
  amount: null,
  fee: 0,
  currency: 'USD',
});
const entry = (o: Partial<JournalEntryLike>): JournalEntryLike => ({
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

describe('coachBrief', () => {
  const txs = [
    tx('buy', 1, 'AAA', 100, 'b1'),
    tx('sell', 4, 'AAA', 110),
    tx('buy', 2, 'BBB', 100, 'b2'),
    tx('sell', 9, 'BBB', 90),
  ];
  const stats = computeJournalStats(
    txs,
    [
      entry({ transactionId: 'b1', setup: 'Breakout', tags: ['fomo'], stop: 95 }),
      entry({ transactionId: 'b2', setup: 'Breakout', tags: ['fomo'], stop: 95 }),
    ],
    { scope: 'journaled' },
  );

  it('lists overall, discipline and group lines compactly', () => {
    const text = coachBrief(stats, { portfolioName: 'Main', scope: 'journaled' });
    expect(text).toContain('portfolio "Main"');
    expect(text).toContain('Overall: n 2, win 50%');
    expect(text).toMatch(/setup Breakout: n 2, win 50%, avgR [+-]?\d/);
    expect(text).toContain('(few trades)');
    expect(text).toContain('Discipline: stop set on 100% of 2 entries');
    expect(text).toContain('tag fomo:');
    expect(text).toContain('best AAA');
    expect(text).not.toContain('Notes');
  });

  it('cuts a group table to its busiest rows and stays under the size cap', () => {
    const many: JournalEntryLike[] = [];
    const t = [];
    for (let i = 0; i < 40; i++) {
      t.push(tx('buy', 1, `S${i}`, 10, `m${i}`), tx('sell', 2, `S${i}`, 11));
      many.push(entry({ transactionId: `m${i}`, setup: `Setup ${i}`, tags: [`tag ${i}`] }));
    }
    const text = coachBrief(computeJournalStats(t, many, { scope: 'journaled' }), {
      portfolioName: 'Big',
      scope: 'journaled',
    });
    expect(text.split('\n').filter((l) => l.startsWith('setup ')).length).toBe(MAX_GROUP_ROWS);
    expect(text).toContain('28 more setup rows left out');
    expect(text.length).toBeLessThanOrEqual(MAX_BRIEF_CHARS);
  });

  it('says PF n/a without losses and notes trades with a P&L', () => {
    const only = computeJournalStats(
      [tx('buy', 1, 'AAA', 100, 'w1'), tx('sell', 2, 'AAA', 110)],
      [entry({ transactionId: 'w1' }), entry({ side: 'short', rMultiple: 1, symbol: 'X' })],
      { scope: 'journaled' },
    );
    const text = coachBrief(only, { portfolioName: 'P', scope: 'journaled' });
    expect(text).toContain('PF n/a (no losses)');
    expect(text).toContain('(1 of 2 trades)');
  });
});
