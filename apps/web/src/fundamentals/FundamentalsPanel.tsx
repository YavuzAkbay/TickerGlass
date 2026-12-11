import { useEffect, useMemo, useState, type ReactNode } from 'react';
import type { FundamentalsData } from '@tickerglass/indicators';
import { linesOf } from '../ai/fundamentals';
import { errorMessage } from '../api/client';
import { useCapabilities, useProviderName, useProviderStore } from '../api/provider';
import type { Fundamentals } from '../api/types';
import { fetchEvents } from '../events/api';
import {
  fetchFundamentals,
  fundamentalsOf,
  StatementsUnavailableError,
} from '../indicators/fundamentals';
import { useT, type MessageKey } from '../i18n';
import { fetchDailyCloses } from '../portfolio/dailyFeed';
import { fmtSigned } from '../sidebar/format';
import { useNow } from '../sidebar/hooks';
import { useChartView } from '../store/chartView';
import { ErrorBox } from '../ui/ErrorBox';
import { Skeleton } from '../ui/Skeleton';
import { EmptyBox } from './Boxes';
import { MetricSpark } from './MetricSpark';
import { PeersTab } from './PeersTab';
import {
  BASES,
  FUND_TABS,
  STATEMENT_KINDS,
  useFundamentalsPrefs,
  type Basis,
  type FundTab,
  type StatementKind,
} from './prefs';
import {
  DASH,
  fmtAmount,
  fmtPerShare,
  periodCounts,
  periodLabel,
  statementOf,
  statementTable,
  type StatementTable,
} from './statements';
import {
  METRICS,
  VALUATION_PERIODS,
  barsNeeded,
  closesToColumns,
  currentMultiples,
  fmtMetric,
  spreadOf,
  valuationByPeriod,
  type Multiples,
  type ValuationRow,
} from './valuation';
import './fundamentals.css';

const TAB_KEYS: Record<FundTab, MessageKey> = {
  statements: 'fund.tab.statements',
  valuation: 'fund.tab.valuation',
  peers: 'fund.tab.peers',
};
const KIND_KEYS: Record<StatementKind, MessageKey> = {
  income: 'fund.kind.income',
  balance: 'fund.kind.balance',
  cashflow: 'fund.kind.cashflow',
};
const BASIS_KEYS: Record<Basis, MessageKey> = {
  annual: 'fund.basis.annual',
  quarterly: 'fund.basis.quarterly',
};
const METRIC_KEYS: Record<(typeof METRICS)[number], MessageKey> = {
  pe: 'fund.val.pe',
  ps: 'fund.val.ps',
  pb: 'fund.val.pb',
  evEbitda: 'fund.val.evEbitda',
  fcfYield: 'fund.val.fcfYield',
};

type Load =
  | { kind: 'loading' }
  | { kind: 'unsupported' }
  | { kind: 'error'; error: string }
  | { kind: 'ready'; res: Fundamentals; data: FundamentalsData | null };

/** The symbol's statements (and splits, best effort); re-asks when the symbol changes. */
function useFundamentalsData(symbol: string, enabled: boolean) {
  const [nonce, setNonce] = useState(0);
  const [done, setDone] = useState<{ key: string; load: Load } | null>(null);
  const key = `${symbol}|${nonce}`;

  useEffect(() => {
    if (!enabled) return;
    let alive = true;
    const finish = (load: Load) => alive && setDone({ key, load });
    (async () => {
      try {
        const res = await fetchFundamentals(symbol);
        const events = useProviderStore.getState().capabilities.events.includes('splits')
          ? await fetchEvents(symbol).catch(() => null)
          : null;
        finish({ kind: 'ready', res, data: fundamentalsOf(res, events) });
      } catch (e) {
        finish(
          e instanceof StatementsUnavailableError
            ? { kind: 'unsupported' }
            : { kind: 'error', error: errorMessage(e) },
        );
      }
    })();
    return () => {
      alive = false;
    };
  }, [symbol, enabled, key]);

  const load: Load = done && done.key === key ? done.load : { kind: 'loading' };
  return { load, retry: () => setNonce((n) => n + 1) };
}

/** Statement table: periods as columns (newest left), a YoY line under the rows that have one. */
export function StatementsTable({
  table,
  currency,
}: {
  table: StatementTable;
  currency?: string | null | undefined;
}) {
  const t = useT();
  return (
    <div className="fv-scroll">
      <table className="fv-table" data-testid="fund-statement">
        {currency ? <caption className="fv-cap">{t('fund.currency', { currency })}</caption> : null}
        <thead>
          <tr>
            <th scope="col" aria-label={t('fund.line')} />
            {table.periods.map((p) => (
              <th key={p} scope="col" className="rs-num">
                {periodLabel(p)}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {table.rows.flatMap((r) => {
            const fmt = r.perShare ? fmtPerShare : fmtAmount;
            const main = (
              <tr key={r.id} data-testid={`fund-row-${r.id}`}>
                <th scope="row" title={r.name}>
                  {r.label ? t(r.label) : r.name}
                </th>
                {r.values.map((v, i) => (
                  <td key={i} className="rs-num">
                    {fmt(v)}
                  </td>
                ))}
              </tr>
            );
            if (!r.yoy) return [main];
            return [
              main,
              <tr key={`${r.id}:yoy`} className="fv-yoy" data-testid={`fund-yoy-${r.id}`}>
                <th scope="row">{t('fund.yoy')}</th>
                {r.yoy.map((g, i) => (
                  <td
                    key={i}
                    className={`rs-num ${g === null ? '' : g > 0 ? 'up' : g < 0 ? 'down' : ''}`}
                  >
                    {g === null ? DASH : fmtSigned(g, 1, '%')}
                  </td>
                ))}
              </tr>,
            ];
          })}
        </tbody>
      </table>
    </div>
  );
}

function Seg<T extends string>(props: {
  label: string;
  items: readonly T[];
  value: T;
  text: (item: T) => string;
  onPick: (item: T) => void;
  testId: string;
}) {
  return (
    <div className="wl-seg fv-seg" role="group" aria-label={props.label}>
      {props.items.map((it) => (
        <button
          key={it}
          type="button"
          aria-pressed={props.value === it}
          data-testid={`${props.testId}-${it}`}
          onClick={() => props.onPick(it)}
        >
          {props.text(it)}
        </button>
      ))}
    </div>
  );
}

function BasisSeg() {
  const t = useT();
  const basis = useFundamentalsPrefs((s) => s.basis);
  return (
    <Seg
      label={t('fund.basis')}
      items={BASES}
      value={basis}
      text={(b) => t(BASIS_KEYS[b])}
      onPick={(b) => useFundamentalsPrefs.getState().setBasis(b)}
      testId="fund-basis"
    />
  );
}

function StatementsTab({ res }: { res: Fundamentals }) {
  const t = useT();
  const provider = useProviderName();
  const kind = useFundamentalsPrefs((s) => s.statement);
  const basis = useFundamentalsPrefs((s) => s.basis);
  const showAll = useFundamentalsPrefs((s) => s.showAll);
  const table = useMemo(
    () => statementTable(statementOf(res, kind, basis), kind, showAll),
    [res, kind, basis, showAll],
  );
  const counts = periodCounts(res);
  return (
    <>
      <div className="fv-tools">
        <Seg
          label={t('fund.statement')}
          items={STATEMENT_KINDS}
          value={kind}
          text={(k) => t(KIND_KEYS[k])}
          onPick={(k) => useFundamentalsPrefs.getState().setStatement(k)}
          testId="fund-kind"
        />
        <BasisSeg />
        <button
          type="button"
          className="fv-chip"
          aria-pressed={showAll}
          data-testid="fund-show-all"
          onClick={() => useFundamentalsPrefs.getState().setShowAll(!showAll)}
        >
          {t('fund.showAll')}
        </button>
      </div>
      <div className="fv-body">
        {table ? (
          <StatementsTable table={table} currency={res.info?.currency} />
        ) : (
          <EmptyBox
            title={t('fund.noStatementTitle')}
            text={t('fund.noStatement')}
            testId="fund-empty"
          />
        )}
      </div>
      <p className="fv-note" data-testid="fund-footer">
        {t('fund.footer', { provider, annual: counts.annual, quarterly: counts.quarterly })}
      </p>
    </>
  );
}

const signClass = (v: number | null) => (v === null ? '' : v < 0 ? 'down' : '');

/** Multiples per metric: trend bars, min / median / max over the shown periods and now; then by period. */
export function ValuationView({
  rows,
  current,
  basis,
}: {
  rows: ValuationRow[];
  current: Multiples | null;
  basis: Basis;
}) {
  const t = useT();
  // `rows` is oldest first (the trend bars read left to right); the period table is not.
  const newestFirst = [...rows].reverse();
  return (
    <>
      <div className="fv-scroll">
        <table className="fv-table fv-val" data-testid="fund-valuation">
          <thead>
            <tr>
              <th scope="col" aria-label={t('fund.val.metric')} />
              <th scope="col" aria-label={t('fund.val.trend')} />
              <th scope="col" className="rs-num">
                {t('fund.val.min')}
              </th>
              <th scope="col" className="rs-num">
                {t('fund.val.median')}
              </th>
              <th scope="col" className="rs-num">
                {t('fund.val.max')}
              </th>
              <th scope="col" className="rs-num">
                {t('fund.val.now')}
              </th>
            </tr>
          </thead>
          <tbody>
            {METRICS.map((m) => {
              const values = rows.map((r) => r.values[m]);
              const sp = spreadOf(values);
              const name = t(METRIC_KEYS[m]);
              return (
                <tr key={m} data-testid={`fund-val-${m}`}>
                  <th scope="row">{name}</th>
                  <td className="fv-spark-cell">
                    <MetricSpark
                      values={values}
                      label={t('fund.val.spark', { metric: name, count: values.length })}
                    />
                  </td>
                  <td className="rs-num">{fmtMetric(m, sp?.min)}</td>
                  <td className="rs-num">{fmtMetric(m, sp?.median)}</td>
                  <td className="rs-num">{fmtMetric(m, sp?.max)}</td>
                  <td className={`rs-num fv-now ${signClass(current?.[m] ?? null)}`}>
                    {fmtMetric(m, current?.[m])}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <h3 className="fv-sub">{t('fund.val.byPeriod')}</h3>
      <div className="fv-scroll">
        <table className="fv-table" data-testid="fund-val-periods">
          <thead>
            <tr>
              <th scope="col" aria-label={t('fund.val.metric')} />
              {newestFirst.map((r) => (
                <th key={r.t} scope="col" className="rs-num">
                  {periodLabel(r.t)}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {METRICS.map((m) => (
              <tr key={m}>
                <th scope="row">{t(METRIC_KEYS[m])}</th>
                {newestFirst.map((r) => (
                  <td key={r.t} className={`rs-num ${signClass(r.values[m])}`}>
                    {fmtMetric(m, r.values[m])}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="fv-note">
        {t(basis === 'annual' ? 'fund.val.noteAnnual' : 'fund.val.noteQuarterly')}
      </p>
    </>
  );
}

const HOUR_MS = 3_600_000;
const NO_BARS = closesToColumns([]);

function ValuationTab({
  symbol,
  data,
  info,
}: {
  symbol: string;
  data: FundamentalsData | null;
  info: Fundamentals['info'];
}) {
  const t = useT();
  const basis = useFundamentalsPrefs((s) => s.basis);
  const now = useNow(HOUR_MS);
  const lines = useMemo(
    () =>
      data ? { quarterly: linesOf(data, 'Quarterly'), annual: linesOf(data, 'Annual') } : null,
    [data],
  );
  const selected = lines?.[basis] ?? null;
  const count = VALUATION_PERIODS[basis];
  const limit = useMemo(() => {
    const first = selected ? valuationByPeriod(selected, NO_BARS, count)[0] : undefined;
    return first ? barsNeeded(first.t, Math.floor(now / 1000)) : 0;
  }, [selected, count, now]);

  const [nonce, setNonce] = useState(0);
  const [bars, setBars] = useState<{
    key: string;
    closes?: { t: number; c: number }[];
    error?: string;
  } | null>(null);
  const key = `${symbol}|${limit}|${nonce}`;
  useEffect(() => {
    if (!limit) return;
    let alive = true;
    fetchDailyCloses(symbol, limit).then(
      (closes) => alive && setBars({ key, closes }),
      (e: unknown) => alive && setBars({ key, error: errorMessage(e) }),
    );
    return () => {
      alive = false;
    };
  }, [symbol, limit, key]);
  const got = bars && bars.key === key ? bars : null;

  const view = useMemo(() => {
    if (!selected || !got?.closes) return null;
    const cols = closesToColumns(got.closes);
    const price = got.closes.length ? got.closes[got.closes.length - 1]!.c : NaN;
    return {
      rows: valuationByPeriod(selected, cols, count),
      current: currentMultiples(lines?.quarterly ?? null, lines?.annual ?? null, info, price),
    };
  }, [selected, got, count, lines, info]);

  let body: ReactNode;
  if (!selected)
    body = (
      <EmptyBox
        title={t('fund.val.emptyTitle')}
        text={t('fund.val.empty')}
        testId="fund-val-empty"
      />
    );
  else if (got?.error)
    body = (
      <ErrorBox
        className="fv-error"
        message={t('fund.val.error', { error: got.error })}
        retry={() => setNonce((n) => n + 1)}
      />
    );
  else if (!view) body = <Skeleton />;
  else body = <ValuationView rows={view.rows} current={view.current} basis={basis} />;
  return (
    <>
      <div className="fv-tools">
        <BasisSeg />
      </div>
      <div className="fv-body">{body}</div>
    </>
  );
}

export function FundamentalsPanel() {
  const t = useT();
  const provider = useProviderName();
  const caps = useCapabilities();
  const tab = useFundamentalsPrefs((s) => s.tab);
  const symbol = useChartView((s) => s.symbol);
  const needsStatements = tab !== 'peers';
  const { load, retry } = useFundamentalsData(
    symbol,
    needsStatements && caps.fundamentalsStatements,
  );

  let body: ReactNode;
  if (tab === 'peers') body = <PeersTab symbol={symbol} />;
  else if (!caps.fundamentalsStatements || load.kind === 'unsupported')
    body = (
      <div className="fv-body">
        <EmptyBox
          title={t('fund.unsupportedTitle')}
          text={t('fund.unsupported', { provider })}
          testId="fund-unsupported"
        />
      </div>
    );
  else if (load.kind === 'loading')
    body = (
      <div className="fv-body">
        <Skeleton />
      </div>
    );
  else if (load.kind === 'error')
    body = (
      <div className="fv-body">
        <ErrorBox
          className="fv-error"
          message={t('fund.error', { error: load.error })}
          retry={retry}
        />
      </div>
    );
  else if (periodCounts(load.res).annual + periodCounts(load.res).quarterly === 0)
    body = (
      <div className="fv-body">
        <EmptyBox
          title={t('fund.noStatementsTitle')}
          text={t('fund.noStatements')}
          testId="fund-empty"
        />
      </div>
    );
  else if (tab === 'statements') body = <StatementsTab res={load.res} />;
  else body = <ValuationTab symbol={symbol} data={load.data} info={load.res.info ?? {}} />;

  return (
    <div className="fv-panel" data-testid="fund-panel">
      <div className="wl-seg fv-tabs" role="group" aria-label={t('fund.tabs')}>
        {FUND_TABS.map((k) => (
          <button
            key={k}
            type="button"
            aria-pressed={tab === k}
            data-testid={`fund-tab-${k}`}
            onClick={() => useFundamentalsPrefs.getState().setTab(k)}
          >
            {t(TAB_KEYS[k])}
          </button>
        ))}
      </div>
      {body}
    </div>
  );
}
