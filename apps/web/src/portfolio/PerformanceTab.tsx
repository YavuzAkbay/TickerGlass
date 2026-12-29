import { MIN_RETURNS, riskStats } from '@tickerglass/portfolio';
import { LineChart as ChartIcon } from 'lucide-react';
import { useMemo } from 'react';
import type { Portfolio, Transaction } from '../api/portfolio';
import { LineChart } from '../ui/LineChart';
import { Segmented } from '../ui/Segmented';
import { Skeleton } from '../ui/Skeleton';
import { useT } from '../i18n';
import { PanelEmpty } from '../ui/PanelEmpty';
import { fmtDay, fmtMonth, fmtPct, tone } from './fmt';
import { RANGES, sliceRange } from './range';
import { LimitInput } from './AllocationTab';
import { usePortfolio } from './store';
import type { PerformanceHistory } from './usePerformance';

/** A figure with one line saying what it means. */
function Fact({ label, hint, value }: { label: string; hint: string; value: string }) {
  return (
    <div className="pf-fact">
      <dt>
        {label}
        <span>{hint}</span>
      </dt>
      <dd>{value}</dd>
    </div>
  );
}

interface Props {
  portfolio: Portfolio;
  transactions: readonly Transaction[];
  history: PerformanceHistory;
  wide: boolean;
}

export function PerformanceTab({ portfolio, transactions, history, wide }: Props) {
  const range = usePortfolio((s) => s.range);
  const riskFreePct = usePortfolio((s) => s.riskFreePct);
  const t = useT();
  const { load, retry, result } = history;
  const base = portfolio.baseCurrency;

  const sliced = useMemo(() => (result ? sliceRange(result.points, range) : null), [result, range]);

  const risk = useMemo(
    () =>
      sliced
        ? riskStats(
            sliced.points.map((p) => ({
              t: p.t,
              twr: p.portfolio,
              ...(p.benchmark !== undefined ? { benchmark: p.benchmark } : {}),
            })),
            riskFreePct,
          )
        : null,
    [sliced, riskFreePct],
  );

  if (transactions.length === 0)
    return (
      <PanelEmpty
        icon={ChartIcon}
        title="No performance yet"
        text="Add transactions to see performance."
      />
    );
  if (load.state === 'error')
    return (
      <div className="rs-error pf-err" role="alert">
        <span>Could not load price history: {load.message}</span>
        <button type="button" className="io-btn rs-error-btn" onClick={retry}>
          {t('nav.retry')}
        </button>
      </div>
    );

  const failed = load.state === 'ready' ? load.data.failed : [];
  const cashFallback = !!result?.cashFallback;

  const bench = portfolio.benchmark ?? '';
  const times = sliced?.points.map((p) => p.t) ?? [];
  // Docked, a long range has room for the month and year only.
  const short = !wide && (times.at(-1) ?? 0) - (times[0] ?? 0) > 200 * 86_400;
  const ratio = (v: number | null) => (v === null ? '–' : v.toFixed(2));
  const versus = sliced?.benchmarkReturn === undefined ? null : sliced.twr - sliced.benchmarkReturn;

  return (
    <div>
      {load.state === 'loading' || load.state === 'idle' ? <Skeleton /> : null}

      {sliced && sliced.points.length > 1 ? (
        <>
          <div className="pf-head" data-testid="pf-perf-head">
            <dl className="pf-hero">
              <div className="pf-hero-total">
                <dt>{t('pfx.perf.return')}</dt>
                <dd className={`sx-big ${tone(sliced.twr, 2)}`}>{fmtPct(sliced.twr)}</dd>
              </div>
              {versus !== null ? (
                <>
                  <div>
                    <dt>{bench}</dt>
                    <dd className={tone(sliced.benchmarkReturn, 2)}>
                      {fmtPct(sliced.benchmarkReturn)}
                    </dd>
                  </div>
                  <div>
                    <dt>{t(versus < 0 ? 'pfx.perf.behind' : 'pfx.perf.ahead', { bench })}</dt>
                    <dd className={tone(versus, 2)}>{fmtPct(versus)}</dd>
                  </div>
                </>
              ) : null}
            </dl>
          </div>
          <div className="pf-curve">
            <Segmented
              label={t('pfx.range')}
              value={range}
              options={RANGES.map((r) => ({ value: r, label: r }))}
              onChange={(r) => usePortfolio.getState().set({ range: r })}
            />
            <LineChart
              height={wide ? 260 : 180}
              label={t('pfx.perf.chart')}
              area={false}
              labelAt={(i) => (short ? fmtMonth : fmtDay)(times[i] ?? 0)}
              format={fmtPct}
              series={[
                { name: t('pfx.curvePortfolio'), values: sliced.points.map((p) => p.portfolio) },
                ...(versus !== null
                  ? [
                      {
                        name: bench,
                        values: sliced.points.map((p) => p.benchmark ?? null),
                        tone: 'muted' as const,
                      },
                    ]
                  : []),
              ]}
            >
              {({ y, plotWidth }) => (
                <line className="pf-zero" x1={0} x2={plotWidth} y1={y(0)} y2={y(0)} />
              )}
            </LineChart>
            {versus !== null ? <p className="sx-hint">{t('pfx.perf.dashed', { bench })}</p> : null}
          </div>
          {risk ? (
            <section className="pf-risk" aria-labelledby="pf-risk-title">
              <h3 id="pf-risk-title">{t('portfolio.risk.title')}</h3>
              <dl className="pf-facts">
                <Fact
                  label={t('pfx.perf.fall')}
                  hint={t('pfx.perf.fallHint')}
                  value={`${sliced.maxDrawdownPct.toFixed(2)}%`}
                />
                <Fact
                  label={t('pfx.perf.swing')}
                  hint={t('pfx.perf.swingHint')}
                  value={risk.volatilityPct === null ? '–' : `${risk.volatilityPct.toFixed(2)}%`}
                />
                {versus !== null ? (
                  <Fact
                    label={t('portfolio.risk.beta', { bench })}
                    hint={
                      risk.beta === null
                        ? t('pfx.perf.betaNone')
                        : t('pfx.perf.betaHint', { bench, beta: risk.beta.toFixed(2) })
                    }
                    value={ratio(risk.beta)}
                  />
                ) : null}
                <Fact
                  label={t('portfolio.risk.sharpe')}
                  hint={t('pfx.perf.sharpeHint')}
                  value={ratio(risk.sharpe)}
                />
                <Fact
                  label={t('portfolio.risk.sortino')}
                  hint={t('pfx.perf.sortinoHint')}
                  value={ratio(risk.sortino)}
                />
                <div className="pf-fact">
                  <dt>
                    {t('portfolio.risk.rf')}
                    <span>{t('pfx.perf.rfHint')}</span>
                  </dt>
                  <dd>
                    <LimitInput
                      label={t('portfolio.risk.rf')}
                      value={riskFreePct}
                      step={0.1}
                      onCommit={(v) => usePortfolio.getState().set({ riskFreePct: v })}
                    />
                  </dd>
                </div>
              </dl>
              {risk.returns < MIN_RETURNS || risk.volatilityPct === null ? (
                <p className="sx-hint">
                  {risk.returns < MIN_RETURNS
                    ? t('portfolio.risk.tooFew', { min: String(MIN_RETURNS) })
                    : t('portfolio.risk.flat')}
                </p>
              ) : null}
            </section>
          ) : null}
        </>
      ) : load.state === 'ready' ? (
        <PanelEmpty
          icon={ChartIcon}
          title="Not enough history yet"
          text="At least two days are needed."
        />
      ) : null}

      {result ? (
        <>
          <p className="pf-muted pf-note">
            {result.cashMode
              ? 'Cash is included. Money you add or take out does not count as return.'
              : 'No deposits or withdrawals are recorded, so value counts holdings only and buys and sells count as money moved in or out.'}
          </p>
          {cashFallback ? (
            <div className="pf-warn" role="status">
              Recorded cash did not cover the purchases, so this falls back to holdings only. Add
              the missing deposits for a cash-aware result.
            </div>
          ) : null}
          {result.missing.closes.length || failed.length ? (
            <div className="pf-warn" role="status">
              No price history for {[...new Set([...result.missing.closes, ...failed])].join(', ')};{' '}
              those positions are valued at their last trade price.
            </div>
          ) : null}
          {result.missing.fx.length ? (
            <div className="pf-warn" role="status">
              No exchange-rate history to {base} for {result.missing.fx.join(', ')}; that value is
              skipped.
            </div>
          ) : null}
          {portfolio.benchmark && load.state === 'ready' && !load.data.benchmark ? (
            <div className="pf-warn" role="status">
              Benchmark {portfolio.benchmark} could not be loaded.
            </div>
          ) : null}
        </>
      ) : null}
    </div>
  );
}
