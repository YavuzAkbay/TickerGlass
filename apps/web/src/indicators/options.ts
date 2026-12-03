/** `/options/{symbol}/term` for indicator definitions that read the options term structure. */
import type { OptionsTermData } from '@tickerglass/indicators';
import { ApiError, isUnsupported } from '../api/client';
import { useProviderStore } from '../api/provider';
import { fetchOptionsTerm, type OptionsTermResponse } from '../options/api';

/** Message of an indicator reading options data when the symbol has no listed options. */
export const NO_LISTED_OPTIONS = 'No listed options';

/** Reason shown on an indicator reading options data when the provider has none. */
export const optionsUnavailable = (provider: string): string =>
  `Options data is not available from ${provider}`;

/** The provider has no options (a capability gap, not a failure). */
export class OptionsUnavailableError extends Error {
  constructor(provider: string, options?: ErrorOptions) {
    super(optionsUnavailable(provider), options);
    this.name = 'OptionsUnavailableError';
  }
}

/** The symbol has no listed options. */
export class NoListedOptionsError extends Error {
  constructor(options?: ErrorOptions) {
    super(NO_LISTED_OPTIONS, options);
    this.name = 'NoListedOptionsError';
  }
}

/** The term structure as the indicator runtime's `env.options`, and whether expiries are missing. */
export interface LoadedOptionsTerm {
  data: OptionsTermData;
  /** Some expiries could not be fetched: usable, but worth one more try. */
  partial: boolean;
}

/** The response as `env.options` (usable points only, soonest first). */
export function optionsTermOf(res: OptionsTermResponse): OptionsTermData {
  const expiries = res.expiries
    .filter((e) => Number.isFinite(e.t) && Number.isFinite(e.atmIv) && e.atmIv > 0)
    .map((e) => ({ t: e.t, days: e.daysToExpiry, iv: e.atmIv }))
    .sort((a, b) => a.t - b.t);
  const skipped = res.expiries.length - expiries.length + res.skipped.length + res.failed.length;
  return {
    asOf: res.asOf,
    spot: res.spot ?? NaN,
    horizonDays: res.horizonDays,
    expiries,
    ...(skipped > 0 ? { skipped } : {}),
  };
}

/**
 * The symbol's term structure within `horizonDays` for the indicator runtime. Rejects with
 * OptionsUnavailableError when the provider has no options (without a request when its
 * capabilities say so, or on a 501) and with NoListedOptionsError on a 404.
 */
export async function loadOptionsTerm(
  symbol: string,
  horizonDays: number,
): Promise<LoadedOptionsTerm> {
  const { capabilities, name } = useProviderStore.getState();
  if (!capabilities.options) throw new OptionsUnavailableError(name);
  try {
    const res = await fetchOptionsTerm(symbol, horizonDays);
    return { data: optionsTermOf(res), partial: res.partial };
  } catch (err) {
    if (isUnsupported(err)) throw new OptionsUnavailableError(name, { cause: err });
    if (err instanceof ApiError && err.status === 404)
      throw new NoListedOptionsError({ cause: err });
    throw err;
  }
}
