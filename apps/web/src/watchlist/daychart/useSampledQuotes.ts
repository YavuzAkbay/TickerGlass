import { useEffect, useState } from 'react';
import { useQuoteStore } from '../../quotes/store';
import { getQuoteStream } from '../../quotes/stream';
import type { LiveQuote } from '../../quotes/types';

/** How often the chart moves while quotes tick. */
export const SAMPLE_MS = 2000;
/** First answers arrive right after subscribing: look a few times before settling in. */
const EARLY_MS = [0, 250, 750, 1500];

/**
 * Quotes of `symbols`, sampled rather than followed, so that columns do not jitter with every tick.
 * A new sample is taken only when some change % moved.
 */
export function useSampledQuotes(
  symbols: readonly string[],
): Record<string, LiveQuote | undefined> {
  const key = symbols.join(',');
  const [sample, setSample] = useState<Record<string, LiveQuote | undefined>>({});
  useEffect(() => {
    if (!key) return;
    const list = key.split(',');
    const unsubscribe = getQuoteStream().subscribe(list);
    let seen: string | null = null;
    const take = () => {
      const all = useQuoteStore.getState().quotes;
      const next = Object.fromEntries(list.map((s) => [s, all[s.trim().toUpperCase()]]));
      const signature = list.map((s) => next[s]?.changePercent ?? '').join();
      if (signature === seen) return;
      seen = signature;
      setSample(next);
    };
    const early = EARLY_MS.map((ms) => setTimeout(take, ms));
    const timer = setInterval(take, SAMPLE_MS);
    return () => {
      early.forEach(clearTimeout);
      clearInterval(timer);
      unsubscribe();
    };
  }, [key]);
  return sample;
}
