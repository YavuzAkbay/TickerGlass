/** Money and counts as the report writes them. */

/** `v` in the symbol's currency. Minor units like "GBp" and unknown codes stay plain numbers. */
export function money(v: number, currency: string | null | undefined): string {
  if (!Number.isFinite(v)) return '—';
  const digits = Math.abs(v) >= 100 || Number.isInteger(v) ? 0 : 2;
  const base = { minimumFractionDigits: digits, maximumFractionDigits: digits };
  const code = currency && /^[A-Z]{3}$/.test(currency) ? currency : null;
  return new Intl.NumberFormat(
    'en-US',
    code ? { ...base, style: 'currency', currency: code } : base,
  ).format(v);
}
