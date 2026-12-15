/** The active portfolio's open position in a symbol (for the chart's symbol card). */
import { computeLedger, type Position } from '@tickerglass/portfolio';
import { useMemo } from 'react';
import { toTxs } from './model';
import { canon } from './overlay';
import { activePortfolio, usePortfolio } from './store';

export function useHolding(symbol: string | null): Position | null {
  const txs = usePortfolio((s) => s.transactions);
  const on = usePortfolio((s) => s.chartOverlay);
  const method = usePortfolio((s) => activePortfolio(s)?.costMethod ?? 'fifo');
  return useMemo(() => {
    if (!on || !symbol) return null;
    const sym = canon(symbol);
    const rows = txs.filter((t) => t.symbol && canon(t.symbol) === sym);
    if (!rows.length) return null;
    const ledger = computeLedger(toTxs(rows), { costMethod: method });
    return ledger.positions.find((p) => p.quantity > 1e-9) ?? null;
  }, [txs, on, method, symbol]);
}
