/** Recent trades, newest first. */
import { ArrowDown, ArrowUp } from 'lucide-react';
import { memo, useMemo } from 'react';
import { useT } from '../i18n';
import { fmtPrice, fmtSize, fmtTime } from './format';
import type { TapeTrade } from './hooks';

/** Rows drawn; the newest ones that pass the filter. */
export const TAPE_ROWS = 100;

const Row = memo(function Row({
  item,
  venue,
  side,
  timeZone,
}: {
  item: TapeTrade;
  venue: string;
  side: string;
  timeZone: string | undefined;
}) {
  const [time, price, size, dir] = item.trade;
  const Icon = dir === 1 ? ArrowUp : ArrowDown;
  return (
    <div className={`of-trade ${dir === 1 ? 'of-buy' : 'of-sell'}`} role="row" title={venue}>
      <span role="cell">{fmtTime(time, timeZone)}</span>
      <span role="cell" className="of-price">
        {fmtPrice(price)}
      </span>
      <span role="cell">{fmtSize(size)}</span>
      <span role="cell" className="of-dir">
        <Icon size={12} aria-hidden="true" />
        {side}
      </span>
    </div>
  );
});

export function Tape({
  trades,
  minSize,
  names,
  timeZone,
}: {
  trades: readonly TapeTrade[];
  /** The chart's time zone; undefined for the browser's. */
  timeZone?: string | undefined;
  minSize: number;
  /** Venue id to name. */
  names: ReadonlyMap<string, string>;
}) {
  const t = useT();
  const shown = useMemo(
    () => trades.filter((x) => x.trade[2] >= minSize).slice(0, TAPE_ROWS),
    [trades, minSize],
  );
  return (
    <div className="of-tape" role="table" aria-label={t('of.tape.label')} data-testid="of-tape">
      <div className="of-trade of-head" role="row">
        <span role="columnheader">{t('of.col.time')}</span>
        <span role="columnheader">{t('of.col.price')}</span>
        <span role="columnheader">{t('of.col.size')}</span>
        <span role="columnheader">{t('of.col.side')}</span>
      </div>
      {shown.length ? (
        shown.map((x) => (
          <Row
            key={x.id}
            item={x}
            venue={names.get(x.trade[4]) ?? x.trade[4]}
            side={t(x.trade[3] === 1 ? 'of.side.buy' : 'of.side.sell')}
            timeZone={timeZone}
          />
        ))
      ) : (
        <p className="of-note">{t(trades.length ? 'of.tape.filtered' : 'of.tape.waiting')}</p>
      )}
    </div>
  );
}
