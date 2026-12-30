import type { FundamentalsData } from '@tickerglass/indicators';
import { ChevronDown } from 'lucide-react';
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { linesOf, mixedCurrencies } from '../ai/fundamentals';
import { errorMessage } from '../api/client';
import type { Fundamentals } from '../api/types';
import { useT, type MessageKey } from '../i18n';
import { fetchDailyCloses } from '../portfolio/dailyFeed';
import { useNow } from '../sidebar/hooks';
import { ErrorBox } from '../ui/ErrorBox';
import { Gauge } from '../ui/Gauge';
import { Skeleton } from '../ui/Skeleton';
import { EmptyBox } from './Boxes';
import { MetricSpark } from './MetricSpark';
import type { Basis } from './prefs';
import { periodLabel } from './statements';
import {
  METRICS,
  VALUATION_PERIODS,
  barsNeeded,
  closesToColumns,
  currentMultiples,
  fmtMetric,
  spreadOf,
  valuationByPeriod,
  verdictOf,
  type Metric,
  type Multiples,
  type ValuationRow,
} from './valuation';

const METRIC_KEYS: Record<Metric, MessageKey> = {
  pe: 'fund.val.pe',
  ps: 'fund.val.ps',
  pb: 'fund.val.pb',
  evEbitda: 'fund.val.evEbitda',
  fcfYield: 'fund.val.fcfYield',
};

/** Each multiple on its own past range; opening one lists its periods. `rows` is oldest first. */
export function ValuationList({
  rows,
  current,
}: {
  rows: ValuationRow[];
  current: Multiples | null;
}) {
  const t = useT();
  const [open, setOpen] = useState<Metric | null>(null);
  return (
    <div data-testid="fund-valuation">
      {METRICS.map((m) => {
        const values = rows.map((r) => r.values[m]);
        const sp = spreadOf(values);
        const now = current?.[m] ?? null;
        const verdict = verdictOf(m, now, sp);
        const name = t(METRIC_KEYS[m]);
        const on = open === m;
        return (
          <div key={m} className="fv-mult" data-testid={`fund-val-${m}`}>
            <button type="button" aria-expanded={on} onClick={() => setOpen(on ? null : m)}>
              <ChevronDown size={14} aria-hidden="true" />
              <span>{name}</span>
              <span className="sx-spacer" />
              {verdict ? <span className="sx-hint">{t(`fdx.past.${verdict}`)}</span> : null}
              {now === null ? (
                <span className="sx-hint">{t('fdx.past.none')}</span>
              ) : (
                <span className="sx-num fv-now">{fmtMetric(m, now)}</span>
              )}
            </button>
            {sp && sp.n > 1 ? (
              <Gauge
                lo={sp.min}
                hi={sp.max}
                value={now}
                mark={sp.median}
                ends={[fmtMetric(m, sp.min), fmtMetric(m, sp.max)]}
                label={t('fdx.past.gauge', {
                  metric: name,
                  value: fmtMetric(m, now),
                  min: fmtMetric(m, sp.min),
                  max: fmtMetric(m, sp.max),
                  median: fmtMetric(m, sp.median),
                })}
              />
            ) : null}
            {on ? (
              <div className="fv-mult-more" data-testid="fund-val-periods">
                <div className="fv-mult-spark">
                  <MetricSpark
                    values={values}
                    label={t('fund.val.spark', { metric: name, count: values.length })}
                  />
                  <span className="sx-hint">
                    {t('fdx.past.median', { value: fmtMetric(m, sp?.median) })}
                  </span>
                </div>
                <dl>
                  {[...rows].reverse().map((r) => (
                    <div key={r.t}>
                      <dt>{periodLabel(r.t)}</dt>
                      <dd className="sx-num">{fmtMetric(m, r.values[m])}</dd>
                    </div>
                  ))}
                </dl>
              </div>
            ) : null}
          </div>
        );
      })}
    </div>
  );
}

const HOUR_MS = 3_600_000;
const NO_BARS = closesToColumns([]);

export function ValuationBlock({
  symbol,
  basis,
  data,
  info,
}: {
  symbol: string;
  basis: Basis;
  data: FundamentalsData | null;
  info: Fundamentals['info'];
}) {
  const t = useT();
  const now = useNow(HOUR_MS);
  const lines = useMemo(
    () =>
      data ? { quarterly: linesOf(data, 'Quarterly'), annual: linesOf(data, 'Annual') } : null,
    [data],
  );
  const selected = lines?.[basis] ?? null;
  const mixed = mixedCurrencies(info);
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
      rows: valuationByPeriod(selected, cols, count, mixed),
      current: currentMultiples(lines?.quarterly ?? null, lines?.annual ?? null, info, price),
    };
  }, [selected, got, count, lines, info, mixed]);

  let body: ReactNode;
  if (!selected || !limit)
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
        message={t('fund.val.error', { error: got.error })}
        retry={() => setNonce((n) => n + 1)}
      />
    );
  else if (!view) body = <Skeleton />;
  else
    body = (
      <>
        <p className="sx-hint fv-lead" data-testid="fund-val-lead">
          {mixed
            ? t('fdx.past.mixed', {
                financial: info.financialCurrency!,
                currency: info.currency!,
              })
            : t('fdx.past.hint', { count: view.rows.length })}
        </p>
        <ValuationList rows={view.rows} current={view.current} />
        {mixed ? null : (
          <p className="fv-note">
            {t(basis === 'annual' ? 'fund.val.noteAnnual' : 'fund.val.noteQuarterly')}
          </p>
        )}
      </>
    );
  return (
    <div className="sx-block">
      <div className="sx-head fv-side-head">
        <h3>{t('fdx.past.title')}</h3>
      </div>
      {body}
    </div>
  );
}
