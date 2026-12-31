/**
 * The price ladder: asks above, bids below, the mid price in the middle. It draws a fixed number
 * of slots a side (empty ones included), so it never shifts and the rows are reused from frame to
 * frame; only the text and bar of a changed row are redrawn.
 */
import { ArrowDown, ArrowUp } from 'lucide-react';
import { memo } from 'react';
import { useT } from '../i18n';
import type { BookFrame, BookRow } from './api';
import { fmtPrice, fmtRowPrice, fmtSize } from './format';

export interface LadderRow {
  price: number;
  size: number;
  /** Running total from the best price. */
  total: number;
  full: boolean;
}

/** The best `count` rows of a side with their running totals. */
export function withTotals(rows: readonly BookRow[], count: number): LadderRow[] {
  let total = 0;
  return rows.slice(0, count).map(([price, size, , full]) => {
    total += size;
    return { price, size, total, full: full === 1 };
  });
}

interface SlotProps {
  side: 'ask' | 'bid';
  price: string;
  size: string;
  total: string;
  /** Bar width in percent of the largest size shown. */
  bar: number;
  dim: boolean;
  label: string;
}

const Slot = memo(function Slot({ side, price, size, total, bar, dim, label }: SlotProps) {
  if (!price) return <div className="of-row of-row-empty" aria-hidden="true" />;
  return (
    <div className={`of-row of-${side}${dim ? ' of-partial' : ''}`} role="row">
      <i className="of-bar" style={{ width: `${bar}%` }} aria-hidden="true" />
      <span role="cell" className="of-price">
        <span className="of-said">{label}</span>
        {price}
      </span>
      <span role="cell">{size}</span>
      <span role="cell">{total}</span>
    </div>
  );
});

export function Ladder({ book, rows }: { book: BookFrame; rows: number }) {
  const t = useT();
  const asks = withTotals(book.asks, rows);
  const bids = withTotals(book.bids, rows);
  const maxSize = Math.max(0, ...asks.map((r) => r.size), ...bids.map((r) => r.size));
  const slot = (side: 'ask' | 'bid', i: number) => {
    const row = (side === 'ask' ? asks : bids)[i];
    return (
      <Slot
        key={`${side}${i}`}
        side={side}
        price={row ? fmtRowPrice(row.price, book.step) : ''}
        size={row ? fmtSize(row.size) : ''}
        total={row ? fmtSize(row.total) : ''}
        bar={row && maxSize ? Math.round((row.size / maxSize) * 100) : 0}
        dim={!!row && !row.full}
        label={t(side === 'ask' ? 'of.side.ask' : 'of.side.bid')}
      />
    );
  };
  const slots = Array.from({ length: rows }, (_, i) => i);
  return (
    <div className="of-ladder" role="table" aria-label={t('of.book.label')} data-testid="of-ladder">
      <div className="of-row of-head" role="row">
        <span role="columnheader">{t('of.col.price')}</span>
        <span role="columnheader">{t('of.col.size')}</span>
        <span role="columnheader">{t('of.col.total')}</span>
      </div>
      {/* Best ask last, next to the middle line. */}
      <div role="rowgroup" data-testid="of-asks">
        {[...slots].reverse().map((i) => slot('ask', i))}
      </div>
      <div className="of-mid" aria-hidden="true">
        <span>
          <ArrowUp size={12} />
          {t('of.asks')}
        </span>
        <b>{book.mid === null ? '' : fmtPrice(book.mid)}</b>
        <span>
          {t('of.bids')}
          <ArrowDown size={12} />
        </span>
      </div>
      <div role="rowgroup" data-testid="of-bids">
        {slots.map((i) => slot('bid', i))}
      </div>
    </div>
  );
}
