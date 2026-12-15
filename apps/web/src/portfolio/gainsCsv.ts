import type { GainLine } from '@tickerglass/portfolio';
import { csvField, csvTextField } from '../chart/exportData';

export const GAINS_CSV_HEADER = [
  'symbol',
  'currency',
  'acquired',
  'sold',
  'quantity_split_adjusted',
  'proceeds',
  'cost',
  'gain',
  'holding_days',
  'term',
  'proceeds_base',
  'cost_base',
  'gain_base',
  'fx_flag',
] as const;

/** Plain decimal text: no exponent, trailing zeros and "-0" dropped. */
function trimmed(fixed: string): string {
  const t = fixed.includes('.') ? fixed.replace(/\.?0+$/, '') : fixed;
  return t === '-0' || t === '' ? '0' : t;
}

/**
 * A money amount with up to 8 decimals and at most 15 significant digits (no float noise on huge
 * values). Negative numbers stay numbers, never formula-guarded.
 */
export function csvMoney(v: number | null): string {
  if (v === null || !Number.isFinite(v)) return '';
  if (v === 0) return '0';
  const decimals = Math.min(8, Math.max(0, 14 - Math.floor(Math.log10(Math.abs(v)))));
  return trimmed(v.toFixed(decimals));
}

/** A quantity with 15 significant digits (so 5e-7 stays 0.0000005, 0.1 stays 0.1). */
export function csvQuantity(v: number): string {
  if (!Number.isFinite(v)) return '';
  if (v === 0) return '0';
  const decimals = Math.min(100, Math.max(0, 14 - Math.floor(Math.log10(Math.abs(v)))));
  return trimmed(v.toFixed(decimals));
}

/**
 * CSV of report lines: ISO local dates, own-currency and base amounts. `fx_flag` is `ok`, `live`
 * (converted at today's rate) or `missing` (no rate: the base columns are empty). Symbols and
 * currencies are user-controlled text, so they get the spreadsheet formula guard. LF newlines.
 */
export function gainsCsv(lines: readonly GainLine[]): string {
  const rows = lines.map((l) =>
    [
      csvTextField(l.symbol),
      csvTextField(l.currency),
      l.acquiredDay,
      l.soldDay,
      csvQuantity(l.quantity),
      csvMoney(l.proceeds),
      csvMoney(l.cost),
      csvMoney(l.gain),
      String(l.holdingDays),
      l.term,
      csvMoney(l.proceedsBase),
      csvMoney(l.costBase),
      csvMoney(l.gainBase),
      l.fx,
    ].join(','),
  );
  return [GAINS_CSV_HEADER.map(csvField).join(','), ...rows].join('\n');
}

/** `tickerglass-gains-<portfolio>-<year>.csv`, safe for file systems. */
export function gainsCsvFilename(portfolioName: string, year: number | string): string {
  const name =
    portfolioName
      .normalize('NFC')
      .replace(/[^\p{L}\p{N}._-]+/gu, '-')
      .replace(/^[-.]+|[-.]+$/g, '')
      .slice(0, 40) || 'portfolio';
  return `tickerglass-gains-${name}-${year}.csv`;
}
