/** A run's results: the verdict, the rule against holding, the trades; the rest under "More detail". */
import type { Trade } from '@tickerglass/backtest';
import { useMemo, useState, type KeyboardEvent, type ReactNode } from 'react';
import { useT } from '../i18n';
import { changeClass, fmtPrice, fmtSigned } from '../sidebar/format';
import { getChart } from '../store/chart';
import { LineChart } from '../ui/LineChart';
import { useWidth } from '../ui/useWidth';
import { verdict } from './describe';
import { Fold } from './Fold';
import { money } from './format';
import type { BacktestRun } from './store';

/** Newest trades drawn and listed. */
const MAX_TRADES = 300;
/** Points per chart line: enough for any panel width. */
const MAX_POINTS = 800;
/** Fewer closed trades than this says little about the rules. */
const FEW_TRADES = 5;

const pct = (v: number) => (Number.isFinite(v) ? `${fmtSigned(v, 2)}%` : '—');
const num = (v: number, d = 2) =>
  Number.isFinite(v) ? fmtPrice(v, d) : v === Infinity ? '∞' : '—';
const cls = (v: number) => changeClass(v, 2);

/**
 * Split `n` bars into at most `MAX_POINTS` buckets: each one's last index, and the deepest
 * drop inside it, so thinning never hides the worst moment.
 */
export function thin(equity: ArrayLike<number>): { at: number[]; drop: number[] } {
  const n = equity.length;
  const step = Math.max(1, Math.ceil(n / MAX_POINTS));
  const at: number[] = [];
  const drop: number[] = [];
  let peak = -Infinity;
  let worst = 0;
  for (let i = 0; i < n; i++) {
    const e = equity[i]!;
    peak = Math.max(peak, e);
    if (peak > 0) worst = Math.min(worst, (e / peak - 1) * 100);
    if ((i + 1) % step === 0 || i === n - 1) {
      at.push(i);
      drop.push(worst);
      worst = 0;
    }
  }
  return { at, drop };
}

function useDates(run: BacktestRun, short = false) {
  return useMemo(() => {
    const intraday = !/[DWM]$/.test(run.interval);
    const f = new Intl.DateTimeFormat('en-US', {
      timeZone: run.timezone,
      month: 'short',
      // A narrow chart has no room for the whole date on its axis.
      ...(short
        ? intraday
          ? { day: 'numeric' }
          : { year: 'numeric' }
        : {
            year: 'numeric',
            day: 'numeric',
            ...(intraday ? { hour: '2-digit', minute: '2-digit', hour12: false } : {}),
          }),
    });
    return (t: number) => f.format(new Date(t * 1000));
  }, [run.timezone, run.interval, short]);
}

function showTrade(run: BacktestRun, t: Trade) {
  const chart = getChart();
  if (chart && chart.getSymbol() === run.symbol)
    chart.setVisibleLogicalRange(t.entryIndex - 20, t.exitIndex + 20);
}

/** One bar per trade, up or down by its result; the focused one is described underneath. */
function TradeBars({
  trades,
  run,
  currency,
}: {
  trades: Trade[];
  run: BacktestRun;
  currency: string | null;
}) {
  const t = useT();
  const shown = trades.slice(-MAX_TRADES);
  const [picked, setPicked] = useState<number | null>(null);
  const at = picked !== null && picked < shown.length ? picked : shown.length - 1;
  const max = Math.max(1e-9, ...shown.map((x) => Math.abs(x.pnlPct)));
  const cur = shown[at]!;
  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    const to =
      e.key === 'ArrowLeft'
        ? at - 1
        : e.key === 'ArrowRight'
          ? at + 1
          : e.key === 'Home'
            ? 0
            : e.key === 'End'
              ? shown.length - 1
              : null;
    if (to === null) return;
    e.preventDefault();
    const next = Math.max(0, Math.min(shown.length - 1, to));
    setPicked(next);
    e.currentTarget.querySelectorAll('button')[next]?.focus();
  };
  const describe = (x: Trade) =>
    t(x.exitReason === 'open' ? 'stx.tradeOpen' : 'stx.tradeDetail', {
      n: x.n,
      side: t(`stx.side.${x.side}`),
      pct: pct(x.pnlPct),
      pnl: `${x.pnl >= 0 ? '+' : ''}${money(x.pnl, currency)}`,
      bars: x.bars,
      reason: t(`stx.reason.${x.exitReason}`),
    });
  return (
    <>
      <div
        className="bt-tbars"
        role="group"
        aria-label={t('stx.each')}
        onKeyDown={onKey}
        onPointerLeave={() => setPicked(null)}
      >
        {shown.map((x, i) => (
          <button
            key={x.n}
            type="button"
            tabIndex={i === at ? 0 : -1}
            className={x.pnlPct >= 0 ? 'up' : 'down'}
            data-picked={picked === i || undefined}
            aria-label={describe(x)}
            onFocus={() => setPicked(i)}
            onPointerEnter={() => setPicked(i)}
            onClick={() => showTrade(run, x)}
          >
            <i style={{ height: `${Math.max(2, (Math.abs(x.pnlPct) / max) * 48)}%` }} />
          </button>
        ))}
      </div>
      <p className="sx-hint bt-tdetail">{describe(cur)}</p>
    </>
  );
}

function TradeRows({ trades, run }: { trades: Trade[]; run: BacktestRun }) {
  const tr = useT();
  const date = useDates(run);
  const shown = trades.slice(-MAX_TRADES).reverse();
  return (
    <ul className="bt-trades" aria-label={tr('stx.list.label')}>
      {shown.map((t) => (
        <li key={t.n}>
          <button
            type="button"
            className="bt-trade"
            onClick={() => showTrade(run, t)}
            title={tr('stx.list.show')}
          >
            <span className="bt-trade-main">
              <span>
                <span className="bt-muted">#{t.n}</span>{' '}
                <span className={t.side === 'long' ? 'up' : 'down'}>
                  {t.side === 'long' ? 'Long' : 'Short'}
                </span>{' '}
                <span className="bt-muted">{tr(`stx.reason.${t.exitReason}`)}</span>
              </span>
              <span className="bt-muted rs-num">
                {date(t.entryTime)} →{' '}
                {t.exitReason === 'open' ? tr('stx.list.now') : date(t.exitTime)}
              </span>
              <span className="bt-muted rs-num">
                {fmtPrice(t.entryPrice, run.decimals)} → {fmtPrice(t.exitPrice, run.decimals)}
              </span>
            </span>
            <span className={`bt-trade-pnl rs-num ${cls(t.pnl)}`}>
              <span>{fmtSigned(t.pnl, 2)}</span>
              <span className="bt-muted">{pct(t.pnlPct)}</span>
            </span>
          </button>
        </li>
      ))}
    </ul>
  );
}

function Stats({ items }: { items: [label: string, value: string, tone?: string][] }) {
  return (
    <dl className="sx-stats">
      {items.map(([label, value, tone]) => (
        <div key={label}>
          <dt>{label}</dt>
          <dd className={tone}>{value}</dd>
        </div>
      ))}
    </dl>
  );
}

/** The four figures a beginner needs; pressing a name explains it. */
function Figures({ items }: { items: [label: string, value: string, what: string][] }) {
  const [open, setOpen] = useState<string | null>(null);
  const what = items.find(([label]) => label === open)?.[2];
  return (
    <>
      <dl className="bt-figures">
        {items.map(([label, value, help]) => (
          <div key={label}>
            <dt>
              <button
                type="button"
                className="bt-term"
                title={help}
                aria-expanded={open === label}
                onClick={() => setOpen((o) => (o === label ? null : label))}
              >
                {label}
              </button>
            </dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
      {what ? (
        <p className="sx-hint bt-what" role="status">
          {what}
        </p>
      ) : null}
    </>
  );
}

/** A short state with one thing to do about it. */
export function Notice({
  title,
  children,
  action,
}: {
  title?: string;
  children: ReactNode;
  action?: { label: string; run: () => void };
}) {
  return (
    <div className="bt-notice">
      {title ? (
        <h3 className="bt-verdict" data-testid="bt-verdict">
          {title}
        </h3>
      ) : null}
      <p className="sx-hint">{children}</p>
      {action ? (
        <button type="button" className="io-btn" onClick={action.run}>
          {action.label}
        </button>
      ) : null}
    </div>
  );
}

export function Report({
  run,
  stale,
  currency,
  need,
  onChangeRules,
}: {
  run: BacktestRun;
  stale: boolean;
  currency: string | null;
  /** Bars the longest indicator of the rules needs. */
  need: number;
  onChangeRules: () => void;
}) {
  const t = useT();
  const [chartRef, chartWidth] = useWidth();
  const date = useDates(run, chartWidth > 0 && chartWidth < 420);
  const [more, setMore] = useState(false);
  const s = run.result.stats;
  const trades = run.result.openTrade
    ? [...run.result.trades, run.result.openTrade]
    : run.result.trades;
  const bars = run.result.equity.length;

  const chart = useMemo(() => {
    const { equity } = run.result;
    const { at, drop } = thin(equity);
    const first = run.close.find((c) => Number.isFinite(c) && c > 0);
    const hold = at.map((i) => {
      const c = run.close[i];
      return first && c !== undefined && Number.isFinite(c)
        ? (run.result.stats.initialCapital * c) / first
        : null;
    });
    return { at, drop, hold, equity: at.map((i) => equity[i]!) };
  }, [run]);
  const labelAt = (i: number) => date(run.time[chart.at[i] ?? 0] ?? 0);
  const rulesAction = { label: t('stx.rules'), run: onChangeRules };

  if (run.missing.length && !trades.length)
    return (
      <Notice action={rulesAction}>
        {t('stx.missing', { titles: run.missing.map((m) => m.title).join(', ') })}
      </Notice>
    );
  if (!trades.length)
    return bars <= need ? (
      <Notice title={t('stx.short.title')} action={rulesAction}>
        {t('stx.short.text', { bars, need })}
      </Notice>
    ) : (
      <Notice title={t('stx.never')} action={rulesAction}>
        {t('stx.neverText', { bars: bars.toLocaleString('en-US') })}
        {stale ? ` ${t('stx.stale')}` : ''}
      </Notice>
    );

  const made = s.netProfit + s.openPnl;
  const held = (s.initialCapital * s.buyHoldPct) / 100;
  const { lead } = verdict(s);
  const amount = (v: number) => money(Math.abs(v), currency);
  // Less than half a cent is neither made nor lost.
  const title =
    Math.abs(made) < 0.005
      ? t('stx.even')
      : t(made > 0 ? 'stx.made' : 'stx.lostMoney', { money: amount(made) });
  const hold = t(held >= 0 ? 'stx.holdMade' : 'stx.holdLost', {
    symbol: run.symbol,
    money: amount(held),
  });

  return (
    <>
      <div className="sx-block">
        <h3 className="bt-verdict" data-testid="bt-verdict">
          {title}
        </h3>
        {Number.isFinite(lead) ? (
          <p className="bt-versus" data-testid="bt-versus">
            {t(lead === 0 ? 'stx.same' : lead > 0 ? 'stx.ruleBetter' : 'stx.holdBetter', { hold })}
          </p>
        ) : null}
        <p className="sx-hint bt-ran">
          {t('stx.tested', {
            money: money(s.initialCapital, currency),
            bars: bars.toLocaleString('en-US'),
            interval: run.interval,
            symbol: run.symbol,
          })}
          {run.result.openTrade ? ` ${t('stx.includesOpen')}` : ''}
          {stale ? ` ${t('stx.stale')}` : ''}
        </p>
        {run.missing.length ? (
          <p className="rs-error bt-warn" role="status">
            {t('stx.missing', { titles: run.missing.map((m) => m.title).join(', ') })}
          </p>
        ) : null}
        {s.totalTrades > 0 && s.totalTrades < FEW_TRADES ? (
          <p className="sx-hint bt-warn" role="status">
            {t('stx.fewTrades', { n: s.totalTrades })}
          </p>
        ) : null}
        {chart.at.length > 1 ? (
          <div ref={chartRef}>
            <ul className="bt-legend">
              <li>{t('stx.strategy')}</li>
              <li data-hold="">
                {t('stx.holding')} {run.symbol}
              </li>
            </ul>
            <LineChart
              height={220}
              label={t('stx.equity')}
              labelAt={labelAt}
              format={(x) => num(x, 0)}
              series={[
                { name: t('stx.strategy'), values: chart.equity, tone: 'accent' },
                { name: t('stx.holding'), values: chart.hold, tone: 'muted' },
              ]}
            />
          </div>
        ) : null}
      </div>
      <div className="sx-block">
        <Figures
          items={[
            [t('stx.tradeCount'), `${s.totalTrades}`, t('stx.tradeCountWhat')],
            [
              t('stx.winners'),
              Number.isFinite(s.winRate) ? `${num(s.winRate, 0)}%` : '—',
              t('stx.winnersWhat'),
            ],
            [t('stx.drawdown'), `${num(s.maxDrawdownPct, 1)}%`, t('stx.drawdownWhat')],
            [
              t('stx.inMarket'),
              `${num(s.exposurePct, 0)}%`,
              t('stx.inMarketWhat', { symbol: run.symbol }),
            ],
          ]}
        />
      </div>
      <div className="sx-block">
        <div className="sx-head">
          <h3>{t('stx.each')}</h3>
          <span className="sx-hint">{t('stx.eachWhat')}</span>
        </div>
        <TradeBars trades={trades} run={run} currency={currency} />
      </div>
      <Fold title={t('stx.more')} open={more} onToggle={() => setMore((o) => !o)}>
        <div className="sx-head">
          <h3>{t('stx.figures')}</h3>
        </div>
        <Stats
          items={[
            [
              'Net profit',
              `${fmtSigned(s.netProfit, 2)} (${pct(s.netProfitPct)})`,
              cls(s.netProfit),
            ],
            ['Buy & hold', pct(s.buyHoldPct), cls(s.buyHoldPct)],
            ['Max drawdown', `${num(s.maxDrawdown)} (${num(s.maxDrawdownPct)}%)`],
            ['Long / short', `${s.longTrades} / ${s.shortTrades}`],
            ['Win rate', Number.isFinite(s.winRate) ? `${num(s.winRate, 1)}%` : '—'],
            ['Profit factor', num(s.profitFactor)],
            ['Avg trade', fmtSigned(s.avgTrade, 2), cls(s.avgTrade)],
            ['Avg win / loss', `${num(s.avgWin)} / ${num(s.avgLoss)}`],
            ['Payoff ratio', num(s.payoffRatio)],
            ['Largest win / loss', `${num(s.largestWin)} / ${num(s.largestLoss)}`],
            ['Open P&L', fmtSigned(s.openPnl, 2), cls(s.openPnl)],
            ['CAGR', pct(s.cagrPct), cls(s.cagrPct)],
            ['Sharpe / Sortino', `${num(s.sharpe)} / ${num(s.sortino)}`],
            ['Exposure', `${num(s.exposurePct, 1)}%`],
            ['Avg bars in trade', num(s.avgBarsInTrade, 1)],
            ['Max wins / losses in a row', `${s.maxConsecutiveWins} / ${s.maxConsecutiveLosses}`],
            ['Commission', num(s.commissionPaid)],
            ['Final equity', num(s.finalEquity)],
          ]}
        />
        <div className="sx-head bt-sub">
          <h3>{t('stx.drop')}</h3>
        </div>
        <LineChart
          height={120}
          area={false}
          label={t('stx.drop')}
          labelAt={labelAt}
          format={(x) => `${num(x, 0)}%`}
          series={[{ name: t('stx.dropSeries'), values: chart.drop, tone: 'down' }]}
        />
        <div className="sx-head bt-sub">
          <h3>{t('stx.list')}</h3>
        </div>
        <TradeRows trades={trades} run={run} />
      </Fold>
    </>
  );
}
