import type { Ledger, RebalanceResult, Valuation, ValuationRow } from '@tickerglass/portfolio';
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
import { useT } from '../i18n';
import { currencyPrefix, fmtAuto } from '../sidebar/format';
import { FilterMenu } from '../ui/FilterMenu';
import { Gauge } from '../ui/Gauge';
import { PanelEmpty } from '../ui/PanelEmpty';
import { useLongPress } from '../ui/useLongPress';
import type { Classify } from './allocation';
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
import { buyMore, positionMenu, sell, showTransactions, type PositionRef } from './positionActions';
import { openComposer, usePortfolio } from './store';
import { draftTrade, holdingPlans, type HoldingPlan } from './targets';

const SORT_LABEL: Record<HoldingsSort, string> = {
  value: 'Value',
  day: 'Day',
  pnl: 'P&L',
  name: 'A–Z',
};

/** Above this many positions a filter box appears. */
const FILTER_FROM = 10;

const NOTE_KEY = {
  onTarget: 'portfolio.rebal.onTarget',
  inBand: 'portfolio.rebal.inBand',
  noSells: 'portfolio.rebal.noSells',
  tooSmall: 'portfolio.rebal.tooSmall',
  unpriced: 'portfolio.rebal.lineUnpriced',
} as const;

const refOf = (row: ValuationRow): PositionRef => ({
  symbol: row.symbol,
  currency: row.currency,
  quantity: row.quantity,
  last: row.last,
});

const openChart = (symbol: string) => commands.execute('chart.setSymbol', symbol);

function RowActions({ row }: { row: ValuationRow }) {
  const ref = refOf(row);
  return (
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
  );
}

/** "Buy 3", "Sell 6", "On target": the way back to the saved target. */
function Trade({ plan, row }: { plan: HoldingPlan | undefined; row: ValuationRow }) {
  const t = useT();
  if (!plan) return <span className="pf-muted">–</span>;
  const tr = plan.trade;
  if (!tr) return <span className="pf-muted">{plan.note ? t(NOTE_KEY[plan.note]) : '–'}</span>;
  const side = t(tr.side === 'buy' ? 'portfolio.rebal.buy' : 'portfolio.rebal.sell');
  return (
    <button
      type="button"
      className="pf-trade"
      title={t('portfolio.rebal.draftTitle')}
      aria-label={`${side} ${tr.shares === null ? '' : `${fmtQty(tr.shares)} `}${row.symbol}`}
      onClick={(e) => {
        e.stopPropagation();
        draftTrade(tr, [row]);
      }}
    >
      {side}{' '}
      <span className={tr.shares === null ? 'pf-money' : undefined}>
        {tr.shares === null ? fmtMoney(tr.amount, row.currency) : fmtQty(tr.shares)}
      </span>
    </button>
  );
}

interface RowProps {
  row: ValuationRow;
  base: string;
  showFx: boolean;
  plan: HoldingPlan | undefined;
  showTrades: boolean;
}

/** Everything the narrow columns cannot show. Tooltips cannot be blurred: no amounts when hidden. */
function rowTitle(row: ValuationRow, base: string, showFx: boolean, privacy: boolean): string {
  const foreign = row.currency !== base;
  const facts = [
    `avg ${currencyPrefix(row.currency)}${fmtAuto(row.avgCost)}`,
    `last ${row.last === null ? 'n/a' : fmtAuto(row.last)}${foreign ? ` ${row.currency}` : ''}`,
    `weight ${fmtWeight(row.weight)}`,
    showFx && foreign && !privacy && row.unrealizedFxBase !== null
      ? `of which FX ${fmtMoneySigned(row.unrealizedFxBase, base)}`
      : '',
  ];
  return `${facts.filter(Boolean).join(', ')}\nClick to open on chart`;
}

/** Docked: the two-line row. */
function PositionRow({ row, base, showFx, plan, showTrades }: RowProps) {
  const ref = refOf(row);
  const long = useLongPress((x, y) => positionMenu(ref, x, y));
  const privacy = usePortfolio((s) => s.privacy);
  const digits = moneyDigits(row.currency);
  const foreign = row.currency !== base;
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
        title={rowTitle(row, base, showFx, privacy)}
        onClick={() => openChart(row.symbol)}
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
      <RowActions row={row} />
      {showTrades ? (
        <div className="pf-pos-trade">
          <Trade plan={plan} row={row} />
        </div>
      ) : null}
    </li>
  );
}

function Weight({ pct, target }: { pct: number | null; target: number | null }) {
  const t = useT();
  const text = fmtWeight(pct === null ? null : pct / 100);
  return (
    <span className="pf-weight">
      <span className="sx-num">{text}</span>
      {target === null ? (
        <span className="pf-wbar" aria-hidden="true">
          <i style={{ width: `${Math.max(0, Math.min(100, pct ?? 0))}%` }} />
        </span>
      ) : (
        <Gauge
          lo={target - 6}
          hi={target + 6}
          value={pct}
          mark={target}
          label={t('pfx.weightTarget', { weight: text, target: fmtWeight(target / 100) })}
        />
      )}
    </span>
  );
}

/** Workspace: the table row. */
function TableRow({
  row,
  base,
  showFx,
  plan,
  showTrades,
  name,
}: RowProps & { name: string | null }) {
  const ref = refOf(row);
  const long = useLongPress((x, y) => positionMenu(ref, x, y));
  const privacy = usePortfolio((s) => s.privacy);
  const digits = moneyDigits(row.currency);
  const weight = plan?.weight ?? (row.weight === null ? null : row.weight * 100);
  return (
    <tr
      className="pf-pos"
      title={rowTitle(row, base, showFx, privacy)}
      onClick={() => openChart(row.symbol)}
      onContextMenu={(e) => {
        e.preventDefault();
        positionMenu(ref, e.clientX, e.clientY);
      }}
      {...long}
    >
      <th scope="row">
        <button type="button" className="pf-pos-sym">
          {row.symbol}
          {row.currency !== base ? <span className="pf-pos-ccy">{row.currency}</span> : null}
        </button>
        {name && name !== row.symbol ? <span className="pf-pos-name">{name}</span> : null}
      </th>
      <td className="pf-c-qty">{fmtQty(row.quantity)}</td>
      <td className="pf-c-avg">{fmtAuto(row.avgCost)}</td>
      <td className="pf-c-last">{row.last === null ? 'n/a' : fmtAuto(row.last)}</td>
      <td className="pf-money">{fmtMoney(row.marketValue, row.currency)}</td>
      <td className={tone(row.unrealized, digits)}>
        <span className="pf-money">{fmtMoneySigned(row.unrealized, row.currency)}</span>
        <small>{fmtPct(row.unrealizedPct)}</small>
      </td>
      <td>
        <Weight pct={weight} target={plan?.target ?? null} />
      </td>
      <td className={`pf-c-day ${tone(row.dayChangePct, 2)}`}>{fmtPct(row.dayChangePct)}</td>
      {showTrades ? (
        <td>
          <Trade plan={plan} row={row} />
        </td>
      ) : null}
      {/* The buttons act on the row, not on "open the chart". */}
      <td className="pf-c-acts" onClick={(e) => e.stopPropagation()}>
        <RowActions row={row} />
      </td>
    </tr>
  );
}

interface Props {
  portfolio: Portfolio;
  transactions: readonly Transaction[];
  ledger: Ledger;
  valuation: Valuation;
  classify: Classify;
  plan: RebalanceResult | null;
  wide: boolean;
}

export function Holdings({
  portfolio,
  transactions,
  ledger,
  valuation,
  classify,
  plan,
  wide,
}: Props) {
  const t = useT();
  const base = portfolio.baseCurrency;
  const sortBy = usePortfolio((s) => s.holdingsSort);
  const wantTrades = usePortfolio((s) => s.showTrades);
  const mode = usePortfolio((s) => s.rebalanceMode);
  const [filter, setFilter] = useState('');
  const [closedOpen, setClosedOpen] = useState(false);
  // The FX split is only meaningful once every foreign buy has a dated rate.
  const showFx =
    valuation.rows.some((r) => r.currency !== base && r.unrealizedFxBase !== null) &&
    valuation.missingHistoricalFx.length === 0;
  const sorted = useMemo(() => sortHoldings(valuation.rows, sortBy), [valuation.rows, sortBy]);
  const q = filter.trim().toUpperCase();
  const rows = q ? sorted.filter((r) => r.symbol.includes(q)) : sorted;
  const closed = useMemo(() => closedPositions(ledger), [ledger]);
  const targets = portfolio.targets;
  const plans = useMemo(
    () => (plan && targets ? holdingPlans(plan, targets.level, mode) : null),
    [plan, targets, mode],
  );
  const hasTargets = !!targets && Object.keys(targets.weights).length > 0;
  const showTrades = wantTrades && hasTargets;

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

  // Weights are of the whole portfolio when targets are per holding, else of the holdings.
  const ofTotal = plans !== null && targets?.level === 'holding';
  const total = plan?.total ?? 0;
  // One cash line in the base currency is already the Cash figure at the top.
  const manyCash = valuation.cash.length > 1 || valuation.cash.some((c) => c.currency !== base);
  // Targets for symbols that are not held have no row here.
  const unheld = plan?.trades.filter((tr) => !valuation.rows.some((r) => r.symbol === tr.symbol));
  const goRebalance = () =>
    usePortfolio.getState().set({ tab: 'analysis', analysisSection: 'rebalance' });

  return (
    <div>
      <div className="sx-head pf-holdhead">
        <h3>
          {t('pfx.holdings')} <span className="pf-count">{valuation.rows.length}</span>
        </h3>
        {plans ? (
          <span className="sx-hint sx-wide">
            {t(ofTotal ? 'pfx.gaugeHint' : 'pfx.sectorTargetsHint')}
          </span>
        ) : null}
        <span className="sx-spacer" />
        <FilterMenu
          label={t('pfx.sortBy', { by: SORT_LABEL[sortBy] })}
          testId="pf-sort"
          placement="bottom-end"
          groups={[
            {
              id: 'sort',
              options: HOLDINGS_SORTS.map((id) => ({ value: id, label: SORT_LABEL[id] })),
              selected: [sortBy],
              onChange: ([id]) => usePortfolio.getState().set({ holdingsSort: id as HoldingsSort }),
            },
          ]}
        />
        {hasTargets ? (
          <button
            type="button"
            className="sx-chip"
            aria-pressed={showTrades}
            onClick={() => usePortfolio.getState().set({ showTrades: !wantTrades })}
          >
            {t('pfx.showTrades')}
          </button>
        ) : (
          <button type="button" className="sx-chip" onClick={goRebalance}>
            {t('pfx.setTargets')}
          </button>
        )}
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
      {!valuation.rows.length ? (
        <PanelEmpty icon={Briefcase} title="No open positions" text="Every position is closed." />
      ) : !rows.length ? (
        <p className="pf-muted pf-pad">No position matches “{filter}”.</p>
      ) : wide ? (
        <div className="pf-tablewrap">
          <table className="pf-table" aria-label="Positions">
            <thead>
              <tr>
                <th scope="col">{t('pfx.col.symbol')}</th>
                <th scope="col" className="pf-c-qty">
                  {t('pfx.col.shares')}
                </th>
                <th scope="col" className="pf-c-avg">
                  {t('pfx.col.average')}
                </th>
                <th scope="col" className="pf-c-last">
                  {t('pfx.col.last')}
                </th>
                <th scope="col">{t('pfx.col.value')}</th>
                <th scope="col">{t('pfx.col.gain')}</th>
                <th scope="col">{t('pfx.col.weight')}</th>
                <th scope="col" className="pf-c-day">
                  {t('pfx.today')}
                </th>
                {showTrades ? <th scope="col">{t('pfx.col.trade')}</th> : null}
                <th scope="col" className="pf-c-acts">
                  <span className="sr-only">{t('pfx.col.actions')}</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <TableRow
                  key={`${r.symbol}-${r.currency}`}
                  row={r}
                  base={base}
                  showFx={showFx}
                  plan={plans?.get(r.symbol)}
                  showTrades={showTrades}
                  name={classify(r.symbol)?.name ?? null}
                />
              ))}
              {q
                ? null
                : valuation.cash.map((c) => (
                    <tr key={c.currency} className="pf-cashrow">
                      <th scope="row">
                        {t('pfx.cash')}
                        {manyCash ? <span className="pf-pos-ccy">{c.currency}</span> : null}
                      </th>
                      <td className="pf-c-qty" />
                      <td className="pf-c-avg" />
                      <td className="pf-c-last" />
                      <td className={`pf-money ${tone(c.amount, moneyDigits(c.currency))}`}>
                        {fmtMoney(c.amount, c.currency)}
                      </td>
                      <td />
                      <td>
                        {ofTotal && plan && c.valueBase !== null ? (
                          <Weight
                            pct={(c.valueBase / total) * 100}
                            // The cash target is what the holding targets leave over.
                            target={valuation.cash.length === 1 ? plan.cashTargetPct : null}
                          />
                        ) : null}
                      </td>
                      <td className="pf-c-day" />
                      {showTrades ? <td /> : null}
                      <td className="pf-c-acts" />
                    </tr>
                  ))}
            </tbody>
          </table>
        </div>
      ) : (
        <ul className="pf-positions" aria-label="Positions">
          {rows.map((r) => (
            <PositionRow
              key={`${r.symbol}-${r.currency}`}
              row={r}
              base={base}
              showFx={showFx}
              plan={plans?.get(r.symbol)}
              showTrades={showTrades}
            />
          ))}
        </ul>
      )}

      {showTrades && unheld?.length ? (
        <p className="pf-note pf-muted">
          {t('pfx.notHeld', { symbols: unheld.map((tr) => tr.symbol).join(', ') })}{' '}
          <button type="button" className="pf-link" onClick={goRebalance}>
            {t('pfx.openRebalance')}
          </button>
        </p>
      ) : null}

      {!wide && manyCash ? (
        <>
          <div className="pf-section">{t('pfx.cash')}</div>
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
