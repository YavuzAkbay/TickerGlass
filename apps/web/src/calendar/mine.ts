/** The symbols the user holds (active portfolio) or watches (any watchlist). */
import { computeLedger } from '@tickerglass/portfolio';
import { useEffect, useMemo } from 'react';
import { toTxs } from '../portfolio/model';
import { canon } from '../portfolio/overlay';
import { activePortfolio, loadPortfolios, usePortfolio } from '../portfolio/store';
import { useWatchlistStore } from '../watchlist/store';

export interface MySymbols {
  has: (symbol: string) => boolean;
}

export function useMySymbols(): MySymbols {
  const lists = useWatchlistStore((s) => s.lists);
  const txs = usePortfolio((s) => s.transactions);
  const method = usePortfolio((s) => activePortfolio(s)?.costMethod ?? 'fifo');
  const status = usePortfolio((s) => s.listStatus);

  useEffect(() => {
    if (status === 'idle') void loadPortfolios();
  }, [status]);

  return useMemo(() => {
    const watched = new Set<string>();
    for (const list of Object.values(lists))
      for (const it of list.items) if (it.type === 'symbol') watched.add(canon(it.symbol));
    const held = computeLedger(toTxs(txs), { costMethod: method })
      .positions.filter((p) => p.quantity > 1e-9)
      .map((p) => canon(p.symbol));
    const all = new Set([...watched, ...held]);
    return { has: (symbol: string) => all.has(canon(symbol)) };
  }, [lists, txs, method]);
}
