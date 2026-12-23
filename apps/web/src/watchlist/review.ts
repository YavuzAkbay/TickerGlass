import { t } from '../i18n';
import type { ReviewMeta } from './reviewBrief';
import { uniqueSymbols } from './reviewBrief';
import { useUiStore } from '../store/ui';
import { displayedSymbols } from './commands';
import { isFlagRef } from './model';
import { useWatchlistStore } from './store';
import type { ListRef } from './types';

/** Display name of a list for titles: the list name, or the flag colour name for flag lists. */
export function reviewTitle(ref: ListRef): string {
  if (isFlagRef(ref)) {
    const color = ref.slice(5);
    return `${color.charAt(0).toUpperCase()}${color.slice(1)} flag`;
  }
  return useWatchlistStore.getState().lists[ref]?.name ?? '';
}

/** Open the AI review dialog for these symbols (list order). */
export function openWatchlistReview(
  title: string,
  symbols: string[],
  meta: Record<string, ReviewMeta> = {},
): void {
  useUiStore
    .getState()
    .openDialog('watchlistReview', { title, symbols: uniqueSymbols(symbols), meta });
}

/** Section title (real lists, in item order) and flag colour of each symbol. */
export function reviewMeta(
  ref: ListRef | null,
  symbols: readonly string[],
): Record<string, ReviewMeta> {
  const { lists, flags } = useWatchlistStore.getState();
  const sectionOf = new Map<string, string>();
  if (ref && !isFlagRef(ref)) {
    let current: string | undefined;
    for (const i of lists[ref]?.items ?? []) {
      if (i.type === 'section') current = i.title;
      else if (current && !sectionOf.has(i.symbol.toUpperCase()))
        sectionOf.set(i.symbol.toUpperCase(), current);
    }
  }
  const out: Record<string, ReviewMeta> = {};
  for (const raw of symbols) {
    const symbol = raw.toUpperCase();
    const section = sectionOf.get(symbol);
    const flag = flags[symbol]?.color;
    if (section || flag)
      out[symbol] = { ...(section ? { section } : {}), ...(flag ? { flag } : {}) };
  }
  return out;
}

/** Review the symbols of a list as the table shows them. */
export function reviewList(ref: ListRef | null): void {
  if (!ref) return;
  const symbols = displayedSymbols(ref);
  openWatchlistReview(reviewTitle(ref), symbols, reviewMeta(ref, symbols));
}

export const reviewMenuLabel = (selected: boolean): string =>
  t(selected ? 'wl.review.menuSelected' : 'wl.review.menu');
