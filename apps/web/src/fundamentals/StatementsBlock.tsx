import { getIndicator } from '@tickerglass/indicators';
import { LineChart } from 'lucide-react';
import { Fragment, useMemo, useState } from 'react';
import { useProviderName } from '../api/provider';
import type { Fundamentals } from '../api/types';
import { useT, type MessageKey } from '../i18n';
import { addIndicator } from '../indicators/actions';
import { fmtSigned, isNum } from '../sidebar/format';
import { useChartView } from '../store/chartView';
import { useUiStore } from '../store/ui';
import { toast } from '../ui/Toast';
import { EmptyBox } from './Boxes';
import { MetricSpark } from './MetricSpark';
import { PLOT_INDICATORS } from './plot';
import { useFundamentalsPrefs, type Basis, type StatementKind } from './prefs';
import {
  DASH,
  fmtAmount,
  fmtPerShare,
  periodCounts,
  periodLabel,
  statementGrid,
  type GridRow,
  type StatementGrid,
} from './statements';

const GROUP_KEYS: Record<StatementKind, MessageKey> = {
  income: 'fund.kind.income',
  cashflow: 'fund.kind.cashflow',
  balance: 'fdx.group.balance',
};
/** Columns that stay when the section is docked. */
const NARROW_COLUMNS = 3;

const change = (v: number | null | undefined) => (isNum(v) ? fmtSigned(v, 1, '%') : DASH);

/** Adds the line's indicator on the basis on screen, then gets out of the chart's way. */
function plot(type: string, basis: Basis) {
  const period = basis === 'annual' ? 'Annual' : 'Quarterly';
  if (!addIndicator(type, { inputs: { period } })) return false;
  const ui = useUiStore.getState();
  ui.setNavWide(false);
  ui.set({ navSheet: false });
  return true;
}

/** One line's bars per period, losses below the zero line, with each period's year-on-year. */
function Trend({ row, periods }: { row: GridRow; periods: number[] }) {
  const fmt = row.perShare ? fmtPerShare : fmtAmount;
  const known = row.values.filter(isNum);
  const lo = Math.min(0, ...known);
  const span = Math.max(0, ...known) - lo || 1;
  const hasYoy = row.yoy.some(isNum);
  return (
    <div className="fv-trend" data-testid={`fund-trend-${row.id}`}>
      {periods.map((p, i) => {
        const v = row.values[i];
        return (
          <div key={p}>
            <span className="sx-num">{fmt(v)}</span>
            <span className="fv-trend-track">
              {isNum(v) ? (
                <i
                  className={i === periods.length - 1 ? 'last' : undefined}
                  style={{
                    bottom: `${((Math.min(v, 0) - lo) / span) * 100}%`,
                    height: `${(Math.abs(v) / span) * 100}%`,
                  }}
                />
              ) : null}
            </span>
            <span className="sx-hint">{periodLabel(p)}</span>
            {hasYoy ? (
              <span className="sx-hint sx-num" data-testid={`fund-yoy-${row.id}`}>
                {change(row.yoy[i])}
              </span>
            ) : null}
          </div>
        );
      })}
    </div>
  );
}

export function StatementsTable({
  grid,
  open,
  onToggle,
  onPlot,
}: {
  grid: StatementGrid;
  open: string | null;
  onToggle: (key: string) => void;
  onPlot: (type: string) => void;
}) {
  const t = useT();
  const older = grid.periods.length - NARROW_COLUMNS;
  const columns = grid.periods.length + 3;
  return (
    <div className="fv-scroll">
      <table className="fv-table fv-grid" data-testid="fund-statement">
        <thead>
          <tr>
            <th scope="col">{t('fund.line')}</th>
            <th scope="col" className="sx-wide">
              {t('fund.val.trend')}
            </th>
            {grid.periods.map((p, i) => (
              <th key={p} scope="col" className={`rs-num${i < older ? ' sx-wide' : ''}`}>
                {periodLabel(p)}
              </th>
            ))}
            <th scope="col" className="rs-num" title={t('fdx.changeHint')}>
              {t('fdx.change')}
            </th>
          </tr>
        </thead>
        {grid.groups.map((group) => (
          <tbody key={group.kind} data-testid={`fund-group-${group.kind}`}>
            <tr className="fv-group">
              <th scope="colgroup" colSpan={columns}>
                {t(GROUP_KEYS[group.kind])}
              </th>
            </tr>
            {group.rows.map((r) => {
              const key = `${group.kind}:${r.id}`;
              const on = open === key;
              const fmt = r.perShare ? fmtPerShare : fmtAmount;
              const name = r.label ? t(r.label) : r.name;
              const type = PLOT_INDICATORS[r.id];
              return (
                <Fragment key={r.id}>
                  <tr
                    className={`fv-line${on ? ' open' : ''}`}
                    data-testid={`fund-row-${r.id}`}
                    onClick={() => onToggle(key)}
                  >
                    <th scope="row" title={r.name}>
                      <button type="button" aria-expanded={on}>
                        {name}
                      </button>
                    </th>
                    <td className="fv-spark-cell sx-wide">
                      <MetricSpark
                        values={r.values}
                        label={t('fund.val.spark', { metric: name, count: r.values.length })}
                      />
                    </td>
                    {r.values.map((v, i) => (
                      <td key={i} className={`rs-num${i < older ? ' sx-wide' : ''}`}>
                        {fmt(v)}
                      </td>
                    ))}
                    <td className="rs-num">{change(r.yoy[r.yoy.length - 1])}</td>
                  </tr>
                  {on ? (
                    <tr className="fv-expand">
                      <td colSpan={columns}>
                        <Trend row={r} periods={grid.periods} />
                        {type && getIndicator(type) ? (
                          <button
                            type="button"
                            className="io-btn fv-plot"
                            data-testid={`fund-plot-${r.id}`}
                            onClick={() => onPlot(type)}
                          >
                            <LineChart size={14} aria-hidden="true" />
                            {t('fdx.plot')}
                          </button>
                        ) : null}
                      </td>
                    </tr>
                  ) : null}
                </Fragment>
              );
            })}
          </tbody>
        ))}
      </table>
    </div>
  );
}

export function StatementsBlock({ res, basis }: { res: Fundamentals; basis: Basis }) {
  const t = useT();
  const provider = useProviderName();
  const symbol = useChartView((s) => s.symbol);
  const showAll = useFundamentalsPrefs((s) => s.showAll);
  const grid = useMemo(() => statementGrid(res, basis, showAll), [res, basis, showAll]);
  const [open, setOpen] = useState<string | null>(null);
  const counts = periodCounts(res);
  const currency = res.info?.financialCurrency ?? res.info?.currency;
  return (
    <div className="fv-statements">
      <div className="sx-block sx-head">
        <h3>{t('fdx.statements')}</h3>
        <span className="sx-spacer" />
        <button
          type="button"
          className="sx-chip"
          aria-pressed={showAll}
          data-testid="fund-show-all"
          onClick={() => useFundamentalsPrefs.getState().setShowAll(!showAll)}
        >
          {t('fund.showAll')}
        </button>
      </div>
      {grid ? (
        <StatementsTable
          grid={grid}
          open={open}
          onToggle={(key) => setOpen(open === key ? null : key)}
          onPlot={(type) => {
            if (plot(type, basis))
              toast(t('fdx.plotted', { name: getIndicator(type)!.name, symbol }));
          }}
        />
      ) : (
        <EmptyBox
          title={t('fund.noStatementTitle')}
          text={t('fund.noStatement')}
          testId="fund-empty"
        />
      )}
      <p className="fv-note" data-testid="fund-footer">
        {currency ? `${t('fund.currency', { currency })}. ` : null}
        {t('fund.footer', { provider, annual: counts.annual, quarterly: counts.quarterly })}
      </p>
    </div>
  );
}
