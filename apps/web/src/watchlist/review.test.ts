import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useUiStore } from '../store/ui';
import { listActionItems } from '../sidebar/watchlist/ListSwitcher';
import { openWatchlistReview, reviewList, reviewMeta, reviewTitle } from './review';
import { useWatchlistStore } from './store';

vi.mock('../ui/ContextMenu', () => ({ openContextMenu: vi.fn() }));

beforeEach(() => {
  useUiStore.getState().closeDialog();
});

describe('watchlist review entry points', () => {
  it('opens the dialog with title and symbols', () => {
    openWatchlistReview('Tech', ['AAPL', 'MSFT']);
    const ui = useUiStore.getState();
    expect(ui.dialog).toBe('watchlistReview');
    expect(ui.dialogArg).toMatchObject({ title: 'Tech', symbols: ['AAPL', 'MSFT'] });
  });

  it('titles flag lists by colour and real lists by name', () => {
    expect(reviewTitle('flag:red')).toBe('Red flag');
    const id = useWatchlistStore.getState().createList('Growth');
    expect(reviewTitle(id)).toBe('Growth');
  });

  it('adds "Review with AI" to the list actions of real and flag lists', () => {
    const id = useWatchlistStore.getState().createList('Growth');
    for (const ref of [id, 'flag:red'] as const) {
      const labels = listActionItems(ref).map((i) => ('label' in i ? i.label : null));
      expect(labels).toContain('Review with AI');
    }
  });

  it('opens the dialog from the list action with the list symbols', () => {
    const store = useWatchlistStore.getState();
    const id = store.createList('Growth');
    store.addSymbols(id, ['AAPL', 'MSFT']);
    const item = listActionItems(id).find((i) => 'label' in i && i.label === 'Review with AI');
    expect(item && 'onSelect' in item).toBe(true);
    if (item && 'onSelect' in item) item.onSelect?.();
    const ui = useUiStore.getState();
    expect(ui.dialog).toBe('watchlistReview');
    expect(ui.dialogArg).toMatchObject({ title: 'Growth', symbols: ['AAPL', 'MSFT'] });
  });

  it('dedupes and upper-cases symbols', () => {
    openWatchlistReview('X', ['aapl', 'AAPL', 'msft']);
    expect(useUiStore.getState().dialogArg).toMatchObject({ symbols: ['AAPL', 'MSFT'] });
  });

  it('passes section and flag meta of the list', () => {
    const store = useWatchlistStore.getState();
    const id = store.createList('Growth', [
      { type: 'symbol', symbol: 'SPY' },
      { type: 'section', id: 's1', title: 'Core' },
      { type: 'symbol', symbol: 'AAPL' },
    ]);
    store.setFlag('AAPL', 'red');
    store.setFlag('SPY', 'blue');
    expect(reviewMeta(id, ['SPY', 'AAPL'])).toEqual({
      SPY: { flag: 'blue' },
      AAPL: { section: 'Core', flag: 'red' },
    });
    reviewList(id);
    const arg = useUiStore.getState().dialogArg as { meta: Record<string, unknown> };
    expect(arg.meta.AAPL).toEqual({ section: 'Core', flag: 'red' });
  });
});
