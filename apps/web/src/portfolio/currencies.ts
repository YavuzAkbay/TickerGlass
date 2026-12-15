/** Currencies offered by the pickers (ISO 4217) and their display names. Pure. */
import { formatLocale } from '../sidebar/format';

export const CURRENCY_CODES: readonly string[] = [
  'USD',
  'EUR',
  'GBP',
  'JPY',
  'CHF',
  'CAD',
  'AUD',
  'NZD',
  'SEK',
  'NOK',
  'DKK',
  'PLN',
  'CZK',
  'HUF',
  'TRY',
  'ZAR',
  'HKD',
  'SGD',
  'CNY',
  'INR',
  'KRW',
  'TWD',
  'BRL',
  'MXN',
  'ILS',
  'SAR',
  'AED',
  'THB',
  'IDR',
  'MYR',
  'PHP',
  'CLP',
  'COP',
  'RON',
  'ISK',
];

const KNOWN = new Set(CURRENCY_CODES);
export const isKnownCurrency = (code: string): boolean => KNOWN.has(code.trim().toUpperCase());

let names: Intl.DisplayNames | null | undefined;
/** "US Dollar" for USD in the app's locale; the code itself where the browser has no name. */
export function currencyName(code: string): string {
  if (names === undefined) {
    try {
      names = new Intl.DisplayNames([formatLocale(), 'en'], { type: 'currency' });
    } catch {
      names = null;
    }
  }
  try {
    return names?.of(code) ?? code;
  } catch {
    return code;
  }
}

/** The picker's options: the known list, plus `current` when it is a code outside it. */
export function currencyOptions(current: string): string[] {
  const c = current.trim().toUpperCase();
  return c && /^[A-Z]{3}$/.test(c) && !KNOWN.has(c) ? [c, ...CURRENCY_CODES] : [...CURRENCY_CODES];
}
