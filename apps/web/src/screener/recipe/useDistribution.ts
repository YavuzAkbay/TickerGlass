/** Histograms and per-rule counts of the server recipe. */
import { useEffect, useState } from 'react';
import { ApiError } from '../../api/client';
import { distribution } from '../server/api';
import type { DistributionRequest, DistributionResponse } from '../server/types';

export const DISTRIBUTION_DEBOUNCE_MS = 250;

/**
 * The answer of the latest request that succeeded; null before it, after a failure, and for
 * good on an API without the route (the cards then show no histogram and no counts).
 */
export function useDistribution(req: DistributionRequest | null): DistributionResponse | null {
  const key = req ? JSON.stringify(req) : null;
  const [data, setData] = useState<DistributionResponse | null>(null);
  const [unsupported, setUnsupported] = useState(false);

  useEffect(() => {
    if (!key || unsupported) return;
    const ctrl = new AbortController();
    const timer = setTimeout(() => {
      distribution(JSON.parse(key) as DistributionRequest, { signal: ctrl.signal }).then(
        (r) => setData(Array.isArray(r?.counts) && r.fields ? r : null),
        (e: unknown) => {
          if (ctrl.signal.aborted) return;
          // The table reports scan problems; here the extras just go away.
          if (e instanceof ApiError && (e.status === 404 || e.status === 405)) setUnsupported(true);
          setData(null);
        },
      );
    }, DISTRIBUTION_DEBOUNCE_MS);
    return () => {
      clearTimeout(timer);
      ctrl.abort();
    };
  }, [key, unsupported]);

  return data;
}
