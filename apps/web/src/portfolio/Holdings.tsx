import type { Ledger, Valuation, ValuationRow } from '@tickerglass/portfolio';
import {
  Briefcase,
  ChevronRight,
  Minus,
  MoreHorizontal,
  Plus,
  Search,
  Upload,
  Wallet,
} from 'lucide-react';
import { useMemo, useState, type CSSProperties } from 'react';
import { commands } from '../commands/registry';
import type { Portfolio, Transaction } from '../api/portfolio';
import { currencyPrefix, fmtAuto } from '../sidebar/format';
import { PanelEmpty } from '../ui/PanelEmpty';
import { useLongPress } from '../ui/useLongPress';
import {
  fmtDate,
  fmtMoney,
  fmtMoneySigned,
  fmtPct,
  fmtQty,
  fmtWeight,
  moneyDigits,
  tone,
} from './fmt';
import { closedPositions, HOLDINGS_SORTS, sortHoldings, type HoldingsSort } from './model';
import { buyMore, positionMenu, sell, showTransactions } from './positionActions';
import { openComposer, usePortfolio } from './store';

const SORT_LABEL: Record<HoldingsSort, string> = {
  value: 'Value',
  day: 'Day',
  pnl: 'P&L',
  name: 'A–Z',
};

/** Above this many positions a filter box appears. */
const FILTER_FROM = 10;

const FX_TITLE =
  'Price effect: the gain at today’s exchange rate. FX effect: what the invested amount gained or lost from currency moves since each purchase.';

function Stat({
  label,
  value,
  sub,
  tint,
  digits,
  title,
}: {
  label: string;
  value: string;
  sub?: string | undefined;
  /** Colours the value by sign; omit for neutral amounts. */
  tint?: number | null;
  digits?: number;
  title?: string | undefined;
}) {
  const cls = tint === undefined ? '' : tone(tint, digits);
  return (
    <div className="pf-stat" title={title}>
      <span className="pf-stat-label">{label}</span>
      <span className={`pf-stat-value pf-money ${cls}`}>{value}</span>
      {sub ? <span className={`pf-stat-sub ${cls}`}>{sub}</span> : null}
    </div>
  );
}

function PositionRow({ row, base, showFx }: { row: ValuationRow; base: string; showFx: boolean }) {
  const ref = {
    symbol: row.symbol,
    currency: row.currency,
    quantity: row.quantity,
    last: row.last,
  };
  const long = useLongPress((x, y) => positionMenu(ref, x, y));
  const digits = moneyDigits(row.currency);
  const foreign = row.currency !== base;
  const title = [
    `avg ${currencyPrefix(row.currency)}${fmtAuto(row.avgCost)}`,
    `last ${row.last === null ? 'n/a' : fmtAuto(row.last)}${foreign ? ` ${row.currency}` : ''}`,
    `weight ${fmtWeight(row.weight)}`,
    showFx && foreign && row.unrealizedFxBase !== null
      ? `of which FX ${fmtMoneySigned(row.unrealizedFxBase, base)}`
      : '',
  ]
    .filter(Boolean)
    .join(' · ');
  return (
    <li
      className="pf-pos"
      onContextMenu={(e) => {
        e.preventDefault();
        positionMenu(ref, e.clientX, e.clientY);
      }}
      {...long}
    >
      <button
        type="button"
        className="pf-pos-main"
        title={`${title}\nClick to open on chart`}
        onClick={() => commands.execute('chart.setSymbol', row.symbol)}
      >
        <span className="pf-pos-sym">
          {row.symbol}
          {foreign ? <span className="pf-pos-ccy">{row.currency}</span> : null}
        </span>
        <span className="pf-pos-val">
          <span className="pf-money">{fmtMoney(row.marketValue, row.currency)}</span>
          <span className={`pf-pos-day ${tone(row.dayChangePct, 2)}`}>
            {fmtPct(row.dayChangePct)}
          </span>
        </span>
        <span className="pf-pos-qty">
          {fmtQty(row.quantity)} @ {fmtAuto(row.avgCost)}
        </span>
        <span className={`pf-pos-pnl ${tone(row.unrealized, digits)}`}>
          <span className="pf-money">{fmtMoneySigned(row.unrealized, row.currency)}</span>{' '}
          {fmtPct(row.unrealizedPct)}
        </span>
        <span
          className="pf-pos-weight"
          aria-hidden="true"
          style={{ '--w': Math.max(0, Math.min(1, row.weight ?? 0)) } as CSSProperties}
        />
      </button>
      <span className="pf-pos-acts">
        <button
          type="button"
          title={`Buy more ${row.symbol}`}
          aria-label={`Buy more ${row.symbol}`}
          onClick={() => buyMore(ref)}
        >
          <Plus size={14} />
        </button>
        <button
          type="button"
          title={`Sell ${row.symbol}`}
          aria-label={`Sell ${row.symbol}`}
          onClick={() => sell(ref)}
        >
          <Minus size={14} />
        </button>
        <button
          type="button"
          title="More actions"
          className="pf-pos-more"
          aria-label={`More actions for ${row.symbol}`}
          aria-haspopup="menu"
          onClick={(e) => {
            const r = e.currentTarget.getBoundingClientRect();
            positionMenu(ref, r.right, r.bottom);
          }}
        >
          <MoreHorizontal size={14} />
        </button>
      </span>
    </li>
  );
}

interface Props {
  portfolio: Portfolio;
  transactions: readonly Transaction[];
  ledger: Ledger;
  valuation: Valuation;
}

export function Holdings({ portfolio, transactions, ledger, valuation }: Props) {
  const base = portfolio.baseCurrency;
  const tot = valuation.totals;
  const sortBy = usePortfolio((s) => s.holdingsSort);
  const [filter, setFilter] = useState('');
  const [closedOpen, setClosedOpen] = useState(false);
  const digits = moneyDigits(base);
  // The FX split is only meaningful once every foreign buy has a dated rate.
  const showFx =
    valuation.rows.some((r) => r.currency !== base && r.unrealizedFxBase !== null) &&
    valuation.missingHistoricalFx.length === 0;
  const sorted = useMemo(() => sortHoldings(valuation.rows, sortBy), [valuation.rows, sortBy]);
  const q = filter.trim().toUpperCase();
  const rows = q ? sorted.filter((r) => r.symbol.includes(q)) : sorted;
  const closed = useMemo(() => closedPositions(ledger), [ledger]);

  if (transactions.length === 0)
    return (
      <PanelEmpty
        icon={Briefcase}
        title="No transactions yet"
        text="Type a trade in the line above, or start here."
        action={{ label: 'Add trade', icon: Plus, onClick: () => openComposer('buy') }}
        secondary={[
          {
            label: 'Import CSV',
            icon: Upload,
            onClick: () => usePortfolio.getState().set({ importing: true }),
          },
          { label: 'Deposit', icon: Wallet, onClick: () => openComposer('cashIn') },
        ]}
      />
    );

  return (
    <div>
      {ledger.issues.length ? (
        <div className="pf-warn" role="status">
          {ledger.issues.length} transaction{ledger.issues.length === 1 ? '' : 's'} could not be
          applied cleanly:
          <ul>
            {ledger.issues.slice(0, 3).map((i, k) => (
              <li key={`${i.txId}-${k}`}>{i.message}</li>
            ))}
            {ledger.issues.length > 3 ? <li>and {ledger.issues.length - 3} more</li> : null}
          </ul>
        </div>
      ) : null}
      {valuation.missingPrices.length ? (
        <div className="pf-warn" role="status">
          No live price for {valuation.missingPrices.join(', ')}; left out of the totals.
        </div>
      ) : null}
      {valuation.missingHistoricalFx.length ? (
        <div className="pf-warn" role="status">
          No historical {valuation.missingHistoricalFx.join(', ')} exchange rate for some
          transaction dates; today’s rate was used for those, so cost basis and FX gains are
          approximate.
        </div>
      ) : null}
      {valuation.missingFx.length ? (
        <div className="pf-warn" role="status">
          No exchange rate to {base} for {valuation.missingFx.join(', ')}; those holdings and cash
          are left out of the totals.
        </div>
      ) : null}

      <div className="pf-hero">
        <span className="pf-stat-label">Total value</span>
        <div className="pf-hero-line">
          <span className="pf-hero-value pf-money">{fmtMoney(tot.totalValue, base)}</span>
          <span className={`pf-hero-day ${tone(tot.dayChange, digits)}`}>
            <span className="pf-money">{fmtMoneySigned(tot.dayChange, base)}</span>{' '}
            {fmtPct(tot.dayChangePct)} today
          </span>
        </div>
      </div>
      <div className="pf-stats">
        <Stat
          label="Unrealized"
          value={fmtMoneySigned(tot.unrealized, base)}
          sub={fmtPct(tot.unrealizedPct)}
          tint={tot.unrealized}
          digits={digits}
          title={
            showFx
              ? `of which FX ${fmtMoneySigned(tot.unrealizedFx, base)}. ${FX_TITLE}`
              : undefined
          }
        />
        <Stat
          label="Total return"
          value={fmtMoneySigned(tot.totalReturn, base)}
          tint={tot.totalReturn}
          digits={digits}
          title="Realized + unrealized + dividends + interest − fees"
        />
        <Stat
          label="Realized"
          value={fmtMoneySigned(tot.realized, base)}
          tint={tot.realized}
          digits={digits}
        />
        <Stat
          label="Dividends"
          value={fmtMoneySigned(tot.dividends, base)}
          tint={tot.dividends}
          digits={digits}
        />
        <Stat label="Invested" value={fmtMoney(tot.marketValue, base)} />
        <Stat label="Cash" value={fmtMoney(tot.cash, base)} />
      </div>

      <div className="pf-section pf-section-row">
        <span>
          Positions <span className="pf-count">{valuation.rows.length}</span>
        </span>
        <div className="wl-seg pf-sort" role="radiogroup" aria-label="Sort positions">
          {HOLDINGS_SORTS.map((id) => (
            <button
              key={id}
              type="button"
              role="radio"
              aria-checked={sortBy === id}
              aria-pressed={sortBy === id}
              onClick={() => usePortfolio.getState().set({ holdingsSort: id })}
            >
              {SORT_LABEL[id]}
            </button>
          ))}
        </div>
      </div>
      {valuation.rows.length > FILTER_FROM ? (
        <label className="pf-filter">
          <Search size={13} aria-hidden="true" />
          <input
            value={filter}
            placeholder="Filter positions"
            aria-label="Filter positions"
            autoCapitalize="characters"
            spellCheck={false}
            onChange={(e) => setFilter(e.target.value)}
          />
        </label>
      ) : null}
      {rows.length ? (
        <ul className="pf-positions" aria-label="Positions">
          {rows.map((r) => (
            <PositionRow key={`${r.symbol}-${r.currency}`} row={r} base={base} showFx={showFx} />
          ))}
        </ul>
      ) : valuation.rows.length ? (
        <p className="pf-muted pf-pad">No position matches “{filter}”.</p>
      ) : (
        <PanelEmpty icon={Briefcase} title="No open positions" text="Every position is closed." />
      )}

      {/* One cash line in the base currency is already the Cash figure above. */}
      {valuation.cash.length > 1 || valuation.cash.some((c) => c.currency !== base) ? (
        <>
          <div className="pf-section">Cash</div>
          <ul className="pf-rows" aria-label="Cash">
            {valuation.cash.map((c) => (
              <li key={c.currency} className="pf-row">
                <span className="pf-row-sym">{c.currency}</span>
                <span className={`pf-row-r pf-money ${tone(c.amount, moneyDigits(c.currency))}`}>
                  {fmtMoney(c.amount, c.currency)}
                </span>
              </li>
            ))}
          </ul>
        </>
      ) : null}

      {closed.length ? (
        <>
          <button
            type="button"
            className="pf-section pf-disclosure"
            aria-expanded={closedOpen}
            onClick={() => setClosedOpen((o) => !o)}
          >
            <ChevronRight size={13} aria-hidden="true" />
            Closed positions <span className="pf-count">{closed.length}</span>
          </button>
          {closedOpen ? (
            <ul className="pf-rows" aria-label="Closed positions">
              {closed.map((c) => (
                <li key={`${c.symbol}-${c.currency}`}>
                  <button
                    type="button"
                    className="pf-row"
                    title="Show transactions"
                    onClick={() => showTransactions(c.symbol)}
                  >
                    <span className="pf-row-sym">{c.symbol}</span>
                    <span
                      className={`pf-row-r pf-money ${tone(c.realized, moneyDigits(c.currency))}`}
                    >
                      {fmtMoneySigned(c.realized, c.currency)}
                    </span>
                    <span className="pf-row-sub">
                      {c.closedAt ? `closed ${fmtDate(c.closedAt)}` : 'closed'}
                    </span>
                    <span className="pf-row-sub pf-row-r">
                      {c.dividends > 0 ? (
                        <span className="pf-money">
                          {fmtMoney(c.dividends, c.currency)} dividends
                        </span>
                      ) : (
                        'realized'
                      )}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          ) : null}
        </>
      ) : null}
    </div>
  );
}
