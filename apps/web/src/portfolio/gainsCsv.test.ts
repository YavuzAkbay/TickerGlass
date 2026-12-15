import type { GainLine } from '@tickerglass/portfolio';
import { describe, expect, it } from 'vitest';
import { csvMoney, csvQuantity, gainsCsv, gainsCsvFilename } from './gainsCsv';

const line = (o: Partial<GainLine> = {}): GainLine => ({
  txId: 't',
  symbol: 'AAPL',
  currency: 'USD',
  acquired: '',
  sold: '',
  acquiredDay: '2023-01-10',
  soldDay: '2024-05-01',
  quantity: 4,
  proceeds: 520,
  cost: 400,
  gain: 120,
  holdingDays: 477,
  term: 'long',
  taxYear: 2024,
  proceedsBase: 520,
  costBase: 400,
  gainBase: 120,
  fx: 'ok',
  ...o,
});

describe('gainsCsv', () => {
  it('writes the header and one row per line with ISO dates', () => {
    const [head, row] = gainsCsv([line()]).split('\n');
    expect(head).toBe(
      'symbol,currency,acquired,sold,quantity_split_adjusted,proceeds,cost,gain,holding_days,term,proceeds_base,cost_base,gain_base,fx_flag',
    );
    expect(row).toBe('AAPL,USD,2023-01-10,2024-05-01,4,520,400,120,477,long,520,400,120,ok');
  });
  it('keeps negative numbers numeric, drops float noise and leaves missing base empty', () => {
    const row = gainsCsv([
      line({
        gain: -0.1 - 0.2,
        proceedsBase: null,
        costBase: null,
        gainBase: null,
        fx: 'missing',
      }),
    ]).split('\n')[1];
    expect(row).toBe('AAPL,USD,2023-01-10,2024-05-01,4,520,400,-0.3,477,long,,,,missing');
  });
  it('guards formulas and quotes commas in symbols', () => {
    const rows = gainsCsv([line({ symbol: '=CMD()' }), line({ symbol: 'A,B' })]).split('\n');
    expect(rows[1]!.startsWith(`"'=CMD()"`) || rows[1]!.startsWith("'=CMD()")).toBe(true);
    expect(rows[2]!.startsWith('"A,B",')).toBe(true);
  });
  it('is header only without lines', () => {
    expect(gainsCsv([]).split('\n')).toHaveLength(1);
  });
});

describe('csv numbers', () => {
  it('never uses an exponent and trims zeros', () => {
    expect(csvQuantity(5e-7)).toBe('0.0000005');
    expect(csvQuantity(1e-12)).toBe('0.000000000001');
    expect(csvQuantity(0.1)).toBe('0.1');
    expect(csvQuantity(1234.5)).toBe('1234.5');
    expect(csvQuantity(10)).toBe('10');
    expect(csvMoney(1e12)).toBe('1000000000000');
    expect(csvMoney(-123456789012.34)).toBe('-123456789012.34');
    expect(csvMoney(-0.1 - 0.2)).toBe('-0.3');
    expect(csvMoney(-0)).toBe('0');
    expect(csvMoney(-1e-12)).toBe('0');
    expect(csvMoney(2e-8)).toBe('0.00000002');
    expect(csvMoney(null)).toBe('');
  });
  it('writes a tiny quantity and a negative gain in a row', () => {
    const row = gainsCsv([line({ quantity: 5e-7, gain: -12.5, proceeds: 1e12 })]).split('\n')[1];
    expect(row).toBe(
      'AAPL,USD,2023-01-10,2024-05-01,0.0000005,1000000000000,400,-12.5,477,long,520,400,120,ok',
    );
  });
});

describe('gainsCsvFilename', () => {
  it('keeps Unicode letters and digits', () => {
    expect(gainsCsvFilename('Yatırım', 2024)).toBe('tickerglass-gains-Yatırım-2024.csv');
    expect(gainsCsvFilename('長期投資 2', 2024)).toBe('tickerglass-gains-長期投資-2-2024.csv');
    expect(gainsCsvFilename('a/b\\c:d*e', 2024)).toBe('tickerglass-gains-a-b-c-d-e-2024.csv');
  });
  it('sanitizes the portfolio name', () => {
    expect(gainsCsvFilename('My Portfolio', 2024)).toBe('tickerglass-gains-My-Portfolio-2024.csv');
    expect(gainsCsvFilename('../../etc/passwd', 2024)).toBe(
      'tickerglass-gains-etc-passwd-2024.csv',
    );
    expect(gainsCsvFilename('  ', '2025-26')).toBe('tickerglass-gains-portfolio-2025-26.csv');
  });
});
