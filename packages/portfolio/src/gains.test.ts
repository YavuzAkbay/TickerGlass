import { describe, expect, it } from 'vitest';
import {
  gainLines,
  gainYears,
  summarizeGains,
  taxYearOf,
  termOf,
  type GainsOptions,
} from './gains';
import { computeLedger } from './ledger';
import { buy, mk, sell } from './testUtil';
import type { Tx } from './types';

/** ISO instant of a local date (the test is timezone independent). */
const local = (y: number, m: number, d: number, h = 12, min = 0) =>
  new Date(y, m - 1, d, h, min).toISOString();

const usd: GainsOptions = {
  base: 'USD',
  historical: undefined,
  live: () => undefined,
  termSplit: '1y',
  taxYearStart: { month: 1, day: 1 },
};

const lines = (txs: Tx[], method: 'fifo' | 'average', o = usd) =>
  gainLines(computeLedger(txs, { costMethod: method }).realizations, o);

describe('gainLines: cost methods', () => {
  const txs = () => [
    buy(local(2024, 1, 1), 'A', 10, 100, 10),
    buy(local(2024, 1, 2), 'A', 10, 120, 0),
    sell(local(2024, 1, 3), 'A', 15, 130, 15),
  ];

  it('fifo: one line per consumed lot, proceeds pro rata, fees in cost', () => {
    const l = lines(txs(), 'fifo');
    expect(l).toHaveLength(2);
    // Net proceeds 15 x 130 - 15 = 1935 -> 1290 / 645.
    expect(l[0]).toMatchObject({ symbol: 'A', quantity: 10, acquiredDay: '2024-01-01' });
    expect(l[0]!.proceeds).toBeCloseTo(1290, 9);
    expect(l[0]!.cost).toBeCloseTo(1010, 9);
    expect(l[0]!.gain).toBeCloseTo(280, 9);
    expect(l[1]!.quantity).toBe(5);
    expect(l[1]!.proceeds).toBeCloseTo(645, 9);
    expect(l[1]!.cost).toBeCloseTo(600, 9);
    expect(l[1]!.gain).toBeCloseTo(45, 9);
    expect(l[0]!.soldDay).toBe('2024-01-03');
    expect(l[0]!.holdingDays).toBe(2);
    expect(l[1]!.holdingDays).toBe(1);
  });

  it('average cost: each buy gives up the same share, summing to the ledger realized', () => {
    const l = lines(txs(), 'average');
    expect(l).toHaveLength(2);
    // 75 % of each layer: 7.5 sh / 757.5 and 7.5 sh / 900; proceeds 967.5 each.
    expect(l[0]!.quantity).toBeCloseTo(7.5, 9);
    expect(l[0]!.cost).toBeCloseTo(757.5, 9);
    expect(l[0]!.gain).toBeCloseTo(210, 9);
    expect(l[1]!.cost).toBeCloseTo(900, 9);
    expect(l[1]!.gain).toBeCloseTo(67.5, 9);
    expect(l[0]!.gain + l[1]!.gain).toBeCloseTo(277.5, 9);
  });

  it('a split scales the quantity and keeps the cost', () => {
    const l = lines(
      [
        buy(local(2023, 1, 2), 'S', 10, 100),
        mk('split', local(2023, 6, 1), { symbol: 'S', quantity: 2 }),
        sell(local(2024, 2, 1), 'S', 10, 60),
      ],
      'fifo',
    );
    expect(l).toHaveLength(1);
    expect(l[0]!.quantity).toBe(10);
    expect(l[0]!.cost).toBeCloseTo(500, 9);
    expect(l[0]!.proceeds).toBeCloseTo(600, 9);
    expect(l[0]!.gain).toBeCloseTo(100, 9);
    expect(l[0]!.term).toBe('long');
  });

  it('a partial sell leaves the rest of the lot out of the report', () => {
    const l = lines(
      [buy(local(2024, 1, 1), 'P', 10, 10), sell(local(2024, 2, 1), 'P', 4, 12)],
      'fifo',
    );
    expect(l).toHaveLength(1);
    expect(l[0]).toMatchObject({ quantity: 4, proceeds: 48, cost: 40, gain: 8 });
  });

  it('leaves shorts and clamped oversells out', () => {
    const led = computeLedger(
      [buy(local(2024, 1, 1), 'P', 5, 10), sell(local(2024, 2, 1), 'P', 8, 12)],
      { costMethod: 'fifo' },
    );
    const l = gainLines(led.realizations, usd);
    expect(l).toHaveLength(1);
    // Clamped to the 5 held; proceeds are for 5 shares only.
    expect(l[0]).toMatchObject({ quantity: 5, proceeds: 60, cost: 50, gain: 10 });
    expect(led.issues.map((i) => i.code)).toContain('oversell');
  });
});

describe('termOf', () => {
  it('sold exactly one year later is short, a day after is long', () => {
    expect(termOf(local(2023, 3, 15), local(2024, 3, 15, 23, 59), '1y')).toBe('short');
    expect(termOf(local(2023, 3, 15), local(2024, 3, 16, 0, 1), '1y')).toBe('long');
  });
  it('a 29 Feb buy has its anniversary on 28 Feb', () => {
    expect(termOf(local(2024, 2, 29), local(2025, 2, 28), '1y')).toBe('short');
    expect(termOf(local(2024, 2, 29), local(2025, 3, 1), '1y')).toBe('long');
  });
  it('counts across a leap day by calendar, not by 365 days', () => {
    // 2023-03-01 to 2024-03-01 is 366 days: still exactly one year, so short.
    expect(termOf(local(2023, 3, 1), local(2024, 3, 1), '1y')).toBe('short');
    // 2024-03-01 to 2025-03-01 is 365 days: also exactly one year.
    expect(termOf(local(2024, 3, 1), local(2025, 3, 1), '1y')).toBe('short');
    expect(termOf(local(2024, 3, 1), local(2025, 3, 2), '1y')).toBe('long');
  });
  it('no split gives no term', () => {
    expect(termOf(local(2020, 1, 1), local(2024, 1, 1), 'none')).toBe('none');
  });
});

describe('taxYearOf', () => {
  const uk = { month: 4, day: 6 };
  it('calendar year by default', () => {
    expect(taxYearOf(local(2024, 12, 31, 23, 59), { month: 1, day: 1 })).toBe(2024);
    expect(taxYearOf(local(2025, 1, 1, 0, 30), { month: 1, day: 1 })).toBe(2025);
  });
  it('a custom start: 5 April is the old year, 6 April the new one (local boundary)', () => {
    expect(taxYearOf(local(2025, 4, 5, 23, 59), uk)).toBe(2024);
    expect(taxYearOf(local(2025, 4, 6, 0, 0), uk)).toBe(2025);
    expect(taxYearOf(local(2025, 12, 31), uk)).toBe(2025);
    expect(taxYearOf(local(2026, 1, 1), uk)).toBe(2025);
  });
  it('a 29 Feb start begins on 1 March in other years', () => {
    expect(taxYearOf(local(2025, 2, 28), { month: 2, day: 29 })).toBe(2024);
    expect(taxYearOf(local(2025, 3, 1), { month: 2, day: 29 })).toBe(2025);
  });
});

describe('years and totals', () => {
  const txs = () => [
    buy(local(2023, 1, 10), 'A', 10, 100),
    buy(local(2024, 2, 1), 'B', 10, 50),
    sell(local(2024, 3, 1), 'B', 10, 40), // short, -100
    sell(local(2024, 5, 1), 'A', 4, 130), // long, +120
    sell(local(2025, 1, 5), 'A', 6, 90), // long, -60
  ];

  it('lists the years with sales, newest first, and filters per year', () => {
    const l = lines(txs(), 'fifo');
    expect(gainYears(l)).toEqual([2025, 2024]);
    const s = summarizeGains(l.filter((x) => x.taxYear === 2024));
    expect(s.byCurrency.USD).toMatchObject({ proceeds: 400 + 520, cost: 500 + 400 });
    expect(s.byCurrency.USD!.gain).toBeCloseTo(20, 9);
    expect(s.byCurrency.USD!.short).toBeCloseTo(-100, 9);
    expect(s.byCurrency.USD!.long).toBeCloseTo(120, 9);
    expect(s.base.gain).toBeCloseTo(20, 9);
    expect(s.missingFx).toBe(0);
    // Largest absolute gain first.
    expect(s.bySymbol.map((x) => x.symbol)).toEqual(['A', 'B']);
    expect(s.bySymbol[0]).toMatchObject({ quantity: 4, gain: 120, gainBase: 120 });
  });

  it('a custom tax year start moves a sale across the boundary', () => {
    const l = lines(txs(), 'fifo', { ...usd, taxYearStart: { month: 4, day: 6 } });
    // 1 Mar 2024 is in the year starting Apr 2023, 1 May 2024 in the one starting Apr 2024.
    expect(l.map((x) => x.taxYear)).toEqual([2023, 2024, 2024]);
  });

  it('without a term split short and long stay zero', () => {
    const s = summarizeGains(lines(txs(), 'fifo', { ...usd, termSplit: 'none' }));
    expect(s.base.short).toBe(0);
    expect(s.base.long).toBe(0);
    expect(s.base.gain).toBeCloseTo(-40, 9);
  });
});

describe('base conversion', () => {
  const eur = () => [
    buy(local(2024, 1, 10), 'E', 10, 100, 0, { currency: 'EUR' }),
    sell(local(2024, 6, 10), 'E', 10, 110, 0, { currency: 'EUR' }),
  ];
  const opts = (o: Partial<GainsOptions>): GainsOptions => ({ ...usd, ...o });

  it('converts proceeds at the sale day and cost at the buy day', () => {
    const l = lines(
      eur(),
      'fifo',
      opts({
        historical: (_c, t) =>
          t.startsWith(local(2024, 1, 10).slice(0, 4)) &&
          Date.parse(t) < Date.parse(local(2024, 3, 1))
            ? 1.1
            : 1.2,
      }),
    );
    // proceeds 1100 x 1.2 = 1320, cost 1000 x 1.1 = 1100.
    expect(l[0]).toMatchObject({ fx: 'ok', proceedsBase: 1320, gainBase: 220 });
    expect(l[0]!.costBase).toBeCloseTo(1100, 9);
  });

  it("falls back to today's rate and flags it", () => {
    const l = lines(eur(), 'fifo', opts({ historical: () => undefined, live: () => 1.5 }));
    expect(l[0]).toMatchObject({ fx: 'live', proceedsBase: 1650, costBase: 1500, gainBase: 150 });
    expect(summarizeGains(l)).toMatchObject({ liveFx: 1, missingFx: 0 });
  });

  it('flags a foreign line as live while the history lookup is missing', () => {
    const l = lines(eur(), 'fifo', opts({ historical: undefined, live: () => 1.5 }));
    expect(l[0]).toMatchObject({ fx: 'live', proceedsBase: 1650, costBase: 1500 });
    // A base-currency line is never flagged.
    expect(
      lines([buy(local(2024, 1, 1), 'U', 1, 1), sell(local(2024, 2, 1), 'U', 1, 2)], 'fifo')[0]!.fx,
    ).toBe('ok');
  });

  it('leaves a line without any rate out of the base totals and counts it', () => {
    const l = lines(eur(), 'fifo', opts({ historical: () => undefined }));
    expect(l[0]).toMatchObject({ fx: 'missing', proceedsBase: null, gainBase: null });
    const s = summarizeGains(l);
    expect(s.missingFx).toBe(1);
    expect(s.base.gain).toBe(0);
    expect(s.byCurrency.EUR!.gain).toBe(100);
    expect(s.bySymbol[0]!.gainBase).toBeNull();
  });
});

/** Seeded PRNG (mulberry32) so the property test is deterministic. */
function prng(seed: number): () => number {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

describe('property: lines add up to the ledger', () => {
  it.each(['fifo', 'average'] as const)(
    'sum of line gains equals the ledger realized per currency (%s)',
    (method) => {
      const rnd = prng(method === 'fifo' ? 1234 : 98765);
      for (let run = 0; run < 300; run++) {
        const txs: Tx[] = [];
        let day = 1;
        const n = 4 + Math.floor(rnd() * 14);
        for (let i = 0; i < n; i++) {
          day += 1 + Math.floor(rnd() * 40);
          const time = new Date(2022, 0, day, 12).toISOString();
          const sym = rnd() < 0.7 ? 'A' : 'B';
          const currency = sym === 'A' ? 'USD' : 'EUR';
          const qty = Math.round(rnd() * 5000) / 100 + 0.01;
          const price = Math.round(rnd() * 9000) / 100 + 1;
          const fee = rnd() < 0.5 ? Math.round(rnd() * 500) / 100 : 0;
          const roll = rnd();
          if (roll < 0.08)
            txs.push(mk('split', time, { symbol: sym, quantity: rnd() < 0.5 ? 2 : 0.5, currency }));
          else if (roll < 0.5) txs.push(buy(time, sym, qty, price, fee, { currency }));
          else txs.push(sell(time, sym, qty * (rnd() < 0.2 ? 3 : 1), price, fee, { currency }));
        }
        const led = computeLedger(txs, { costMethod: method });
        const got: Record<string, number> = {};
        for (const l of gainLines(led.realizations, {
          ...usd,
          historical: undefined,
          live: () => 1,
        }))
          got[l.currency] = (got[l.currency] ?? 0) + l.gain;
        for (const [ccy, tot] of Object.entries(led.totals))
          expect(Math.abs((got[ccy] ?? 0) - tot.realized), `run ${run} ${ccy}`).toBeLessThan(1e-9);
      }
    },
  );
});
