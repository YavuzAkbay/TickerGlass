import type { Ledger, Valuation } from '@tickerglass/portfolio';
import { useMemo } from 'react';
import type { Portfolio } from '../api/portfolio';
import { useT } from '../i18n';
import { useUiStore } from '../store/ui';
import { LineChart } from '../ui/LineChart';
import { Segmented } from '../ui/Segmented';
import { Skeleton } from '../ui/Skeleton';
import { compactMoney } from './AllocationTab';
import { fmtDay, fmtMoney, fmtMonth, fmtMoneySigned, fmtPct, moneyDigits, tone } from './fmt';
import { valueCurve } from './history';
import { RANGES } from './range';
import { usePortfolio } from './store';
import type { PerformanceHistory } from './usePerformance';

interface Props {
  portfolio: Portfolio;
  ledger: Ledger;
  valuation: Valuation;
}

/** What could not be priced or converted; shown on every tab. */
export function Warnings({ portfolio, ledger, valuation }: Props) {
  const base = portfolio.baseCurrency;
  return (
    <>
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
    </>
  );
}

/** Value, today and unrealized gain, then the quieter figures. */
export function PortfolioHead({ portfolio, valuation }: Omit<Props, 'ledger'>) {
  const t = useT();
  const privacy = usePortfolio((s) => s.privacy);
  const base = portfolio.baseCurrency;
  const tot = valuation.totals;
  const digits = moneyDigits(base);
  // The FX split is only meaningful once every foreign buy has a dated rate. A tooltip cannot be
  // blurred, so it carries no amount while amounts are hidden.
  const fxTitle =
    !privacy &&
    valuation.rows.some((r) => r.currency !== base && r.unrealizedFxBase !== null) &&
    valuation.missingHistoricalFx.length === 0
      ? t('pfx.fxTitle', { amount: fmtMoneySigned(tot.unrealizedFx, base) })
      : undefined;
  const quiet = [
    {
      label: t('pfx.totalReturn'),
      value: fmtMoneySigned(tot.totalReturn, base),
      cls: tone(tot.totalReturn, digits),
      title: t('pfx.totalReturnHint'),
    },
    {
      label: t('pfx.realized'),
      value: fmtMoneySigned(tot.realized, base),
      cls: tone(tot.realized, digits),
    },
    {
      label: t('pfx.dividends'),
      value: fmtMoneySigned(tot.dividends, base),
      cls: tone(tot.dividends, digits),
    },
    { label: t('pfx.invested'), value: fmtMoney(tot.marketValue, base), cls: '' },
    { label: t('pfx.cash'), value: fmtMoney(tot.cash, base), cls: '' },
  ];
  return (
    <div className="pf-head" data-testid="pf-head">
      <dl className="pf-hero">
        <div className="pf-hero-total">
          <dt>{t('pfx.total')}</dt>
          <dd className="sx-big pf-money">{fmtMoney(tot.totalValue, base)}</dd>
        </div>
        <div>
          <dt>{t('pfx.today')}</dt>
          <dd className={tone(tot.dayChange, digits)}>
            <span className="pf-money">{fmtMoneySigned(tot.dayChange, base)}</span>{' '}
            <span>({fmtPct(tot.dayChangePct)})</span>
          </dd>
        </div>
        <div title={fxTitle}>
          <dt>{t('pfx.unrealized')}</dt>
          <dd className={tone(tot.unrealized, digits)}>
            <span className="pf-money">{fmtMoneySigned(tot.unrealized, base)}</span>{' '}
            <span>({fmtPct(tot.unrealizedPct)})</span>
          </dd>
        </div>
      </dl>
      <dl className="pf-quiet">
        {quiet.map((q) => (
          <div key={q.label} title={q.title}>
            <dt>{q.label}</dt>
            <dd className={`pf-money ${q.cls}`}>{q.value}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

/** The value curve above the holdings. */
export function ValueChart({
  portfolio,
  history,
  wide,
}: {
  portfolio: Portfolio;
  history: PerformanceHistory;
  wide: boolean;
}) {
  const t = useT();
  const locale = useUiStore((s) => s.locale);
  const range = usePortfolio((s) => s.range);
  const privacy = usePortfolio((s) => s.privacy);
  const base = portfolio.baseCurrency;
  const { load, retry, result } = history;
  const curve = useMemo(() => (result ? valueCurve(result.points, range) : null), [result, range]);

  const span = curve ? (curve.times.at(-1) ?? 0) - (curve.times[0] ?? 0) : 0;
  const short = !wide && span > 200 * 86_400;

  if (load.state === 'error')
    return (
      <div className="rs-error pf-err" role="alert">
        <span>Could not load price history: {load.message}</span>
        <button type="button" className="io-btn rs-error-btn" onClick={retry}>
          {t('nav.retry')}
        </button>
      </div>
    );

  return (
    <div className="pf-curve" data-testid="pf-curve">
      <Segmented
        label={t('pfx.range')}
        value={range}
        options={RANGES.map((r) => ({ value: r, label: r }))}
        onChange={(r) => usePortfolio.getState().set({ range: r })}
      />
      {curve ? (
        <>
          <LineChart
            height={wide ? 220 : 120}
            label={t('pfx.curve')}
            // Docked, a long range has room for the month and year only.
            labelAt={(i) => (short ? fmtMonth : fmtDay)(curve.times[i] ?? 0)}
            format={(v) => (privacy ? '•••' : compactMoney(locale, v, base))}
            series={[
              { name: t('pfx.curvePortfolio'), values: curve.value },
              ...(curve.benchmark
                ? [
                    {
                      name: portfolio.benchmark ?? '',
                      values: curve.benchmark,
                      tone: 'muted' as const,
                    },
                  ]
                : []),
            ]}
          />
          {curve.benchmark ? (
            <p className="sx-hint">{t('pfx.benchHint', { bench: portfolio.benchmark ?? '' })}</p>
          ) : null}
        </>
      ) : load.state === 'ready' ? (
        <p className="sx-hint">{t('pfx.tooShort')}</p>
      ) : (
        <Skeleton />
      )}
    </div>
  );
}
