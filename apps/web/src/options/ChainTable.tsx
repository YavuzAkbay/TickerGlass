/** The chain around a central strike column; bid and ask cells add legs. */
import { memo, useLayoutEffect, useRef } from 'react';
import { useT, type MessageKey } from '../i18n';
import { fmtPrice } from '../sidebar/format';
import type { OptionContract } from './api';
import {
  fmtCount,
  fmtIv,
  fmtQuote,
  fmtStrike,
  nearestStrikeIndex,
  rowsOfSide,
  spotDividerIndex,
  type ChainRow,
} from './chain';
import type { OptCols, OptSide } from './prefs';
import { quoteOf, type QuoteSide } from './strategy/fromChain';

/** A bid / ask cell that adds a leg: the contract, which quote and the side it sits on. */
export type PickLeg = (kind: 'call' | 'put', c: OptionContract, quote: QuoteSide) => void;

type Col = 'bid' | 'ask' | 'last' | 'iv' | 'vol' | 'oi';
type Kind = 'call' | 'put';

/** Columns per choice; open interest sits outermost and leaves the narrow quote view. */
const COLS: Record<OptCols, Record<Kind, readonly Col[]>> = {
  quotes: { call: ['oi', 'bid', 'ask'], put: ['bid', 'ask', 'oi'] },
  activity: { call: ['oi', 'vol'], put: ['vol', 'oi'] },
  last: { call: ['iv', 'last'], put: ['last', 'iv'] },
};

function cellText(c: OptionContract | null, col: Col): string {
  if (col === 'iv') return fmtIv(c?.iv);
  if (col === 'vol') return fmtCount(c?.volume);
  if (col === 'oi') return fmtCount(c?.openInterest);
  return fmtQuote(c?.[col]);
}

const wideOnly = (cols: OptCols, col: Col): string =>
  cols === 'quotes' && col === 'oi' ? ' sx-wide' : '';

interface RowProps {
  row: ChainRow;
  cols: OptCols;
  side: OptSide;
  atm: boolean;
  /** Inside the expected move. */
  inMove: boolean;
  /** A leg of the strategy uses this strike. */
  marked: boolean;
  onPick?: PickLeg | undefined;
}

const Row = memo(function Row({ row, cols, side, atm, inMove, marked, onPick }: RowProps) {
  const t = useT();
  const cells = (kind: Kind) => {
    const c = row[kind];
    return COLS[cols][kind].map((col) => {
      const text = cellText(c, col);
      const quote = col === 'bid' || col === 'ask' ? col : null;
      const pickable = onPick && c && quote !== null && quoteOf(c, quote) !== null;
      return (
        <td
          key={`${kind}${col}`}
          className={`opt-${kind}${c?.itm ? ' itm' : ''}${wideOnly(cols, col)}${col === 'oi' || col === 'vol' ? ' opt-dim' : ''}`}
          data-testid={`opt-${kind}-${col}`}
        >
          {pickable && quote ? (
            <button
              type="button"
              className="opt-pick-btn"
              aria-label={t(quote === 'bid' ? 'opx.pick.sell' : 'opx.pick.buy', {
                side: t(kind === 'call' ? 'opt.leg.call' : 'opt.leg.put'),
                strike: fmtStrike(row.strike),
                price: text,
              })}
              onClick={() => onPick(kind, c, quote)}
            >
              {text}
            </button>
          ) : (
            text
          )}
        </td>
      );
    });
  };
  return (
    <tr
      className={`opt-row${atm ? ' atm' : ''}${inMove ? ' in-move' : ''}`}
      data-testid={`opt-row-${fmtStrike(row.strike)}`}
      aria-current={atm ? 'true' : undefined}
    >
      {side !== 'puts' ? cells('call') : null}
      <th scope="row" className="opt-strike">
        {fmtStrike(row.strike)}
        {marked ? (
          <span
            className="opt-mark"
            role="img"
            aria-label={t('opx.inStrategy')}
            data-testid="opt-mark"
          />
        ) : null}
      </th>
      {side !== 'calls' ? cells('put') : null}
    </tr>
  );
});

export function ChainTable({
  rows,
  spot,
  currency,
  side = 'both',
  cols = 'quotes',
  marked,
  move,
  scrollKey = '',
  onPick,
}: {
  rows: readonly ChainRow[];
  spot: number | null;
  currency?: string | null | undefined;
  side?: OptSide;
  cols?: OptCols;
  /** Strikes used by the strategy's legs of this expiry. */
  marked?: ReadonlySet<number> | undefined;
  /** Price range of the expected move. */
  move?: { lower: number | null; upper: number | null } | undefined;
  /** A change (symbol, expiry) scrolls back to the money. */
  scrollKey?: string;
  /** Makes the bid and ask cells buttons that add a leg to the strategy. */
  onPick?: PickLeg;
}) {
  const t = useT();
  const shown = rowsOfSide(rows, side);
  const near = nearestStrikeIndex(
    shown.map((r) => r.strike),
    spot,
  );
  const divider = spotDividerIndex(shown, spot);
  const sides: Kind[] = side === 'both' ? ['call', 'put'] : side === 'calls' ? ['call'] : ['put'];
  const span = 1 + sides.reduce((n, k) => n + COLS[cols][k].length, 0);
  const lower = move?.lower ?? null;
  const upper = move?.upper ?? null;

  const box = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = box.current;
    const line = el?.querySelector<HTMLElement>('.opt-spot');
    if (el && line) el.scrollTop = line.offsetTop - el.clientHeight / 2;
  }, [scrollKey]);

  const head = (kind: Kind) =>
    COLS[cols][kind].map((col) => (
      <th key={`${kind}${col}`} scope="col" className={wideOnly(cols, col).trim() || undefined}>
        {t(`opx.col.${kind}.${col}` satisfies MessageKey)}
      </th>
    ));
  const spotRow = (
    <tr key="spot" className="opt-spot" data-testid="opt-spot">
      <td colSpan={span}>
        <span>{t('opt.spot', { price: fmtPrice(spot, 2) })}</span>
      </td>
    </tr>
  );
  return (
    <div className="opt-scroll" ref={box}>
      <table className="opt-table" data-testid="opt-chain">
        {currency ? <caption className="opt-cap">{t('opt.currency', { currency })}</caption> : null}
        <thead>
          <tr>
            {sides.includes('call') ? head('call') : null}
            <th scope="col" className="opt-strike-head">
              {t('opt.col.strike')}
            </th>
            {sides.includes('put') ? head('put') : null}
          </tr>
        </thead>
        <tbody>
          {shown.flatMap((r, i) => {
            const row = (
              <Row
                key={r.strike}
                row={r}
                cols={cols}
                side={side}
                atm={i === near}
                inMove={lower !== null && upper !== null && r.strike >= lower && r.strike <= upper}
                marked={marked?.has(r.strike) ?? false}
                onPick={onPick}
              />
            );
            return i === divider ? [spotRow, row] : [row];
          })}
          {divider === shown.length ? spotRow : null}
        </tbody>
      </table>
    </div>
  );
}
