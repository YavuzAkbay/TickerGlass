/** An amount in the chain's currency; whole amounts without decimals. */
import { formatLocale } from '../sidebar/format';

export function fmtMoney(v: number, currency: string | null | undefined): string {
  const rounded = Math.round(v * 100) / 100;
  const digits = Number.isInteger(rounded) ? 0 : 2;
  const opts = { minimumFractionDigits: digits, maximumFractionDigits: digits };
  // Intl ignores case, so a minor unit such as "GBp" would read as pounds: only plain codes.
  if (currency && /^[A-Z]{3}$/.test(currency))
    return new Intl.NumberFormat(formatLocale(), {
      ...opts,
      style: 'currency',
      currency,
      currencyDisplay: 'narrowSymbol',
    }).format(rounded);
  const n = new Intl.NumberFormat(formatLocale(), opts).format(rounded);
  return currency ? `${n} ${currency}` : n;
}
