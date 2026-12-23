import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { MenuItem } from '../../ui/Menu';
import { useUiStore } from '../../store/ui';
import { useWatchlistStore } from '../store';
import { bulkRowMenu } from './bulkMenu';

const open = vi.hoisted(() => vi.fn());
vi.mock('../../ui/ContextMenu', () => ({ openContextMenu: open }));

beforeEach(() => {
  open.mockReset();
  useUiStore.getState().closeDialog();
});

describe('bulkRowMenu review entry', () => {
  it('offers "Review selected with AI" and opens the dialog with the selection', () => {
    const id = useWatchlistStore.getState().createList('Growth');
    bulkRowMenu(['AAPL', 'MSFT'], id, 0, 0);
    const items = open.mock.calls[0]![2] as MenuItem[];
    const item = items.find((i) => 'label' in i && i.label === 'Review selected with AI');
    expect(item).toBeTruthy();
    if (item && 'onSelect' in item) item.onSelect?.();
    expect(useUiStore.getState().dialog).toBe('watchlistReview');
    expect(useUiStore.getState().dialogArg).toMatchObject({
      title: 'Growth (selection)',
      symbols: ['AAPL', 'MSFT'],
    });
  });
});
