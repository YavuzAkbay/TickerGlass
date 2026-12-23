import {
  currentYield,
  forecast,
  incomeTotals,
  liveFallbackCount,
  rateResolver,
  receivedByPeriod,
  receivedBySymbol,
  withholdingRatios,
  yieldOnCost,
  type HistoricalFx,
  type Ledger,
  type Valuation,
} from '@tickerglass/portfolio';
import { Coins } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import type { Portfolio } from '../api/portfolio';
import { useT } from '../i18n';
import { useLiveQuotes } from '../quotes/hooks';
import { useUiStore } from '../store/ui';
import { PanelEmpty } from '../ui/PanelEmpty';
import { Reveal } from '../ui/Reveal';
import { Skeleton } from '../ui/Skeleton';
import { compactMoney } from './AllocationTab';
import { fmtMoney } from './fmt';
import { monthBars, yearBars } from './incomeSeries';
import { IncomeBars } from './IncomeBars';
import { INCOME_VIEWS, usePortfolio } from './store';
import { amountUnit } from './subunit';
import { useDividendHistory } from './useDividendHistory';

const DAY_MS = 86_400_000;

function Stat({
  label,
  value,
  title,
}: {
  label: string;
  value: string;
  title?: string | undefined;
}) {
  return (
    <div className="pf-stat" title={title}>
      <span className="pf-stat-label">{label}</span>
      <span className="pf-stat-value pf-money">{value}</span>
    </div>
  );
}

const pct = (v: number | null): string => (v === null ? '–' : `${v.toFixed(2)}%`);

const HOUR_MS = 3_600_000;

/** Current time, refreshed hourly and when the tab becomes visible again. */
function useNow(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const tick = () => setNow(Date.now());
    const timer = window.setInterval(tick, HOUR_MS);
    const onVisible = () => {
      if (document.visibilityState === 'visible') tick();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, []);
  return now;
}

interface Props {
  portfolio: Portfolio;
  ledger: Ledger;
  valuation: Valuation;
  fx: HistoricalFx | undefined;
}

/**
 * Dividends received (by month or year) and the next-12-months estimate from the ex-date history.
 * Every figure is gross (before withholding tax) except the stats that say "net".
 */
export function IncomeSection({ portfolio, ledger, valuation, fx }: Props) {
  const t = useT();
  const locale = useUiStore((s) => s.locale);
  const view = usePortfolio((s) => s.incomeView);
  const privacy = usePortfolio((s) => s.privacy);
  const base = portfolio.baseCurrency;
  const now = useNow();

  const held = useMemo(() => valuation.rows.filter((r) => r.quantity > 0), [valuation.rows]);
  const symbols = useMemo(() => [...new Set(held.map((r) => r.symbol))].sort(), [held]);
  const quotes = useLiveQuotes(symbols);
  const { events, pending } = useDividendHistory(symbols, true);

  /** Today's rate of a currency into the base, from the valuation's own lookups. */
  const live = useMemo(() => {
    const m = new Map<string, number>();
    for (const r of valuation.rows) if (r.fxRate !== null) m.set(r.currency, r.fxRate);
    for (const c of valuation.cash) if (c.fxRate !== null) m.set(c.currency, c.fxRate);
    return (ccy: string) => (ccy === base ? 1 : m.get(ccy));
  }, [valuation.rows, valuation.cash, base]);
  const rateAt = useMemo(() => rateResolver(base, fx, live), [base, fx, live]);

  const received = useMemo(() => receivedByPeriod(ledger.flows, rateAt), [ledger.flows, rateAt]);
  const totals = useMemo(
    () => incomeTotals(ledger.flows, rateAt, now),
    [ledger.flows, rateAt, now],
  );
  const bySymbol = useMemo(
    () => receivedBySymbol(ledger.flows, rateAt, now - 365 * DAY_MS, now),
    [ledger.flows, rateAt, now],
  );
  const ratios = useMemo(() => withholdingRatios(ledger.flows, rateAt), [ledger.flows, rateAt]);
  const liveFallback = useMemo(
    () => liveFallbackCount(ledger.flows, base, fx, live),
    [ledger.flows, base, fx, live],
  );

  // A symbol is forecast once its history answered and its amount unit is known (a pence-quoted
  // listing before its quote arrives would read 100x too large).
  const ready = useMemo(() => {
    const out = [];
    let waiting = 0;
    for (const r of held) {
      const u = amountUnit(quotes[r.symbol]?.currency, r.currency);
      if (!(r.symbol in events) || u.pending) {
        waiting++;
        continue;
      }
      out.push({ row: r, unit: u.unit });
    }
    return { rows: out, waiting };
  }, [held, events, quotes]);

  const fc = useMemo(() => {
    if (!ready.rows.length) return null;
    return forecast(
      events,
      ready.rows.map(({ row, unit }) => ({
        symbol: row.symbol,
        currency: row.currency,
        quantity: row.quantity,
        unit,
      })),
      live,
      now,
      (s) => ratios[s] ?? 0,
    );
  }, [ready, events, live, now, ratios]);

  const bars = useMemo(
    () =>
      view === 'year'
        ? yearBars(received.years, fc, now)
        : monthBars(received.months, fc, now, locale),
    [view, received, fc, now, locale],
  );

  if (!ledger.flows.some((f) => f.kind === 'dividend') && held.length === 0)
    return (
      <PanelEmpty
        icon={Coins}
        title={t('portfolio.income.empty.title')}
        text={t('portfolio.income.empty.text')}
      />
    );

  const money = (v: number) => fmtMoney(v, base);
  const fwd = new Map((fc?.bySymbol ?? []).map((s) => [s.symbol, s]));
  const heldSymbols = new Set(held.map((r) => r.symbol));
  const sold = Object.entries(bySymbol).filter(([s, v]) => !heldSymbols.has(s) && v.gross > 0);
  const tableRows = held
    .map((r) => ({
      row: r,
      recv: bySymbol[r.symbol]?.gross ?? 0,
      fwd: fwd.get(r.symbol)?.gross ?? 0,
    }))
    .filter((x) => x.recv > 0 || x.fwd > 0)
    .sort((a, b) => b.fwd + b.recv - (a.fwd + a.recv));
  const failed = held.filter((r) => events[r.symbol] === null).map((r) => r.symbol);
  const noData = [
    ...new Set(
      [...(fc?.noData ?? []), ...(fc?.missingFx ?? [])].filter((s) => !failed.includes(s)),
    ),
  ].sort();
  const barsLabel = privacy
    ? t('portfolio.income.barsLabelPrivate')
    : t('portfolio.income.barsLabel', {
        received: money(
          view === 'year' ? received.years.reduce((a, b) => a + b.gross, 0) : totals.allTime.gross,
        ),
        forecast: money(fc?.gross ?? 0),
      });
  const maxBar = Math.max(0, ...bars.map((b) => b.received + b.forecast));
  const toggle = (
    <div className="wl-seg pf-sort" role="group" aria-label={t('portfolio.income.view')}>
      {INCOME_VIEWS.map((id) => (
        <button
          key={id}
          type="button"
          aria-pressed={view === id}
          onClick={() => usePortfolio.getState().set({ incomeView: id })}
        >
          {t(id === 'month' ? 'portfolio.income.month' : 'portfolio.income.year')}
        </button>
      ))}
    </div>
  );

  return (
    <div className="pf-inc">
      <div className="pf-stats">
        <Stat
          label={t('portfolio.income.t12m')}
          value={money(totals.trailing12m.gross)}
          title={
            sold.length ? t('portfolio.income.soldNote', { n: String(sold.length) }) : undefined
          }
        />
        <Stat label={t('portfolio.income.ytd')} value={money(totals.ytd.gross)} />
        <Stat label={t('portfolio.income.all')} value={money(totals.allTime.gross)} />
        <Stat label={t('portfolio.income.withholding')} value={money(totals.allTime.withholding)} />
        <Stat
          label={t('portfolio.income.fwd')}
          value={fc ? money(fc.gross) : '–'}
          title={t('portfolio.income.fwdHint')}
        />
        <Stat label={t('portfolio.income.fwdNet')} value={fc ? money(fc.net) : '–'} />
      </div>
      {received.missingFx > 0 || totals.missingFx > 0 ? (
        <p className="pf-muted pf-note">
          {t('portfolio.income.missingFx', {
            n: String(Math.max(received.missingFx, totals.missingFx)),
          })}
        </p>
      ) : null}
      {liveFallback > 0 ? (
        <p className="pf-muted pf-note">
          {t('portfolio.income.liveRate', { n: String(liveFallback) })}
        </p>
      ) : null}

      <div className="pf-section pf-section-row">
        <span>{t('portfolio.income.title')}</span>
        {toggle}
      </div>
      {bars.length ? (
        <IncomeBars
          key={view}
          bars={bars}
          label={barsLabel}
          format={money}
          maxLabel={compactMoney(locale, maxBar, base)}
          hideAmounts={privacy}
          receivedLabel={t('portfolio.income.received')}
          forecastLabel={t('portfolio.income.forecast')}
          periodLabel={t('portfolio.income.period')}
        />
      ) : pending || ready.waiting > 0 ? (
        <Skeleton />
      ) : (
        <p className="pf-muted pf-note">{t('portfolio.income.noBars')}</p>
      )}
      <Reveal open={pending || ready.waiting > 0}>
        <p className="pf-muted pf-note">{t('portfolio.income.loading')}</p>
      </Reveal>

      {tableRows.length ? (
        <div className="io-enter">
          <div className="pf-section">{t('portfolio.income.byHolding')}</div>
          <table className="pf-inc-table">
            <thead>
              <tr>
                <th scope="col">{t('portfolio.income.col.symbol')}</th>
                <th scope="col" title={t('portfolio.income.col.recvHint')}>
                  {t('portfolio.income.col.recv')}
                </th>
                <th scope="col" title={t('portfolio.income.fwdHint')}>
                  {t('portfolio.income.col.fwd')}
                </th>
                <th scope="col" title={t('portfolio.income.col.yocHint')}>
                  {t('portfolio.income.col.yoc')}
                </th>
                <th scope="col" title={t('portfolio.income.col.yieldHint')}>
                  {t('portfolio.income.col.yield')}
                </th>
              </tr>
            </thead>
            <tbody>
              {tableRows.map(({ row, recv, fwd: f }) => (
                <tr key={row.symbol}>
                  <th scope="row">{row.symbol}</th>
                  <td className="pf-money">{money(recv)}</td>
                  <td className="pf-money">{money(f)}</td>
                  <td>{pct(yieldOnCost(f, row.costBasisBase))}</td>
                  <td>{pct(currentYield(f, row.marketValueBase))}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
      {sold.length ? (
        <p className="pf-muted pf-note">
          {t('portfolio.income.soldNote', { n: String(sold.length) })}
        </p>
      ) : null}

      {failed.length ? (
        <p className="pf-muted pf-note" data-testid="income-failed">
          {t('portfolio.income.failed', { symbols: failed.join(', ') })}
        </p>
      ) : null}
      {noData.length ? (
        <p className="pf-muted pf-note" data-testid="income-nodata">
          {t('portfolio.income.noData', { symbols: noData.join(', ') })}
        </p>
      ) : null}
      <p className="pf-muted pf-note">{t('portfolio.income.hint')}</p>
    </div>
  );
}
