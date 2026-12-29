import { Activity } from 'lucide-react';
import { useMemo } from 'react';
import { useT } from '../i18n';
import { openInChart } from '../screener/page/actions';
import { fmtInt, fmtPrice, fmtSigned } from '../sidebar/format';
import { ErrorBox } from '../ui/ErrorBox';
import { LineChart } from '../ui/LineChart';
import { PanelEmpty } from '../ui/PanelEmpty';
import { Reveal } from '../ui/Reveal';
import { Skeleton } from '../ui/Skeleton';
import { useBreadthSeries, useBreadthUniverses } from './hooks';
import {
  breadthSeriesSymbols,
  findBreadth,
  lastChange,
  lastDay,
  meterFill,
  seriesCloses,
  signClass,
  splitShare,
  staleDay,
  type BreadthUniverse,
  type OverviewUniverse,
  type SeriesBars,
} from './model';

const dayLabel = (t: number | undefined): string =>
  t === undefined ? '' : new Date(t * 1000).toISOString().slice(5, 10);

/** Closes as a small polyline (neutral colour: breadth is not a price). */
function Trace({ closes }: { closes: readonly number[] }) {
  if (closes.length < 2) return <span className="ov-trace-empty" aria-hidden="true" />;
  const w = 160;
  const h = 26;
  const min = Math.min(...closes);
  const span = Math.max(...closes) - min || 1;
  const pts = closes
    .map(
      (c, i) =>
        `${((i / (closes.length - 1)) * w).toFixed(1)},${(h - 2 - ((c - min) / span) * (h - 4)).toFixed(1)}`,
    )
    .join(' ');
  return (
    <svg
      className="ov-trace"
      width="100%"
      height={h}
      viewBox={`0 0 ${w} ${h}`}
      preserveAspectRatio="none"
      aria-hidden="true"
    >
      <polyline
        points={pts}
        fill="none"
        stroke="currentColor"
        strokeWidth="1.4"
        vectorEffect="non-scaling-stroke"
      />
    </svg>
  );
}

interface TileProps {
  testId: string;
  title: string;
  /** Accessible name of the whole button (the visual parts are decoration). */
  label: string;
  symbol: string | undefined;
  /** Only set when this tile's data is older than the universe's latest day. */
  asOf: string | null;
  children: React.ReactNode;
}

/** One breadth tile; the whole card opens its series on the chart. */
function Tile({ testId, title, label, symbol, asOf, children }: TileProps) {
  const t = useT();
  return (
    <button
      type="button"
      className="ov-tile ov-btile"
      data-testid={testId}
      disabled={!symbol}
      aria-label={label}
      title={symbol ? t('ov.breadth.open', { symbol }) : undefined}
      onClick={() => symbol && openInChart(symbol)}
    >
      <span className="ov-tile-name" aria-hidden="true">
        {title}
      </span>
      {children}
      {asOf ? (
        <span className="ov-tile-asof ov-num" data-testid={`${testId}-asof`} aria-hidden="true">
          {t('ov.breadth.asOf', { date: asOf })}
        </span>
      ) : null}
    </button>
  );
}

function Meter({
  metric,
  title,
  u,
  bars,
}: {
  metric: string;
  title: string;
  u: BreadthUniverse;
  bars: SeriesBars | undefined;
}) {
  const t = useT();
  const value = u.latest?.[metric] ?? null;
  const fill = meterFill(value);
  const delta = lastChange(seriesCloses(bars));
  const change = delta === null ? '' : t('ov.breadth.dayChange', { value: fmtSigned(delta, 1) });
  const label = [
    `${title} ${value === null ? '—' : `${fmtPrice(value, 1)} %`}`,
    change,
    t('ov.breadth.openChart'),
  ]
    .filter(Boolean)
    .join('. ');
  return (
    <Tile
      testId={`ov-breadth-${metric}`}
      title={title}
      label={label}
      symbol={u.symbols?.[metric]}
      asOf={staleDay(lastDay(bars), u.to)}
    >
      <span
        className="ov-tile-num ov-num"
        data-testid={`ov-breadth-${metric}-value`}
        aria-hidden="true"
      >
        {value === null ? '—' : `${fmtPrice(value, 1)}%`}
      </span>
      <span className="ov-meter" aria-hidden="true" data-fill={fill ?? ''}>
        <span className="ov-meter-fill" style={{ width: `${fill ?? 0}%` }} />
        <span className="ov-meter-tick" />
      </span>
      <span className={`ov-tile-sub ov-change ${signClass(delta)}`} aria-hidden="true">
        {change}
      </span>
    </Tile>
  );
}

function Split({
  testId,
  title,
  a,
  b,
  aLabel,
  bLabel,
  u,
  symbolMetric,
  signed,
}: {
  testId: string;
  title: string;
  a: number | null;
  b: number | null;
  aLabel: string;
  bLabel: string;
  u: BreadthUniverse;
  symbolMetric: string;
  signed: boolean;
}) {
  const t = useT();
  const share = splitShare(a, b);
  return (
    <Tile
      testId={testId}
      title={title}
      label={`${title}: ${aLabel} ${a ?? '—'}, ${bLabel} ${b ?? '—'}. ${t('ov.breadth.openChart')}`}
      symbol={u.symbols?.[symbolMetric]}
      asOf={null}
    >
      <span className="ov-split-vals">
        <span className={signed ? 'up' : ''} data-testid={`${testId}-a`}>
          {aLabel} <b className="ov-num">{a === null ? '—' : fmtInt(a)}</b>
        </span>
        <span className={signed ? 'down' : ''} data-testid={`${testId}-b`}>
          {bLabel} <b className="ov-num">{b === null ? '—' : fmtInt(b)}</b>
        </span>
      </span>
      <span className="ov-split" aria-hidden="true">
        <span
          className={`ov-split-a${signed ? ' dir' : ''}`}
          style={{ width: `${share ?? 50}%` }}
        />
        <span className={`ov-split-b${signed ? ' dir' : ''}`} />
      </span>
    </Tile>
  );
}

/** Breadth gauges of one universe: % above MAs, advancers / decliners, highs / lows, McClellan. */
export function BreadthSection({
  universe,
  sector,
}: {
  universe: OverviewUniverse;
  /** Breadth is stored per universe only: with a sector picked, say so. */
  sector: string | null;
}) {
  const t = useT();
  const list = useBreadthUniverses();
  const u = findBreadth(list.data, universe.breadth);
  const symbols = useMemo(() => breadthSeriesSymbols(u), [u]);
  const series = useBreadthSeries(symbols);
  const bars = series.data ?? {};
  const trend = bars.ABOVE50;
  const trendValues = seriesCloses(trend);

  let body;
  if (list.error && !list.data) {
    body = <ErrorBox message={list.error} retry={list.retry} />;
  } else if (!list.data) {
    body = (
      <div className="ov-wait ov-wait-breadth">
        <Skeleton />
      </div>
    );
  } else if (!u) {
    body = (
      <PanelEmpty
        icon={Activity}
        title={t('ov.breadth.empty.title')}
        text={t('ov.breadth.empty.text')}
        testId="ov-breadth-empty"
      />
    );
  } else {
    const mcoCloses = seriesCloses(bars.MCO);
    const mco = u.latest?.MCO ?? null;
    body = (
      <>
        <div className="ov-breadth-grid io-enter">
          <Split
            testId="ov-breadth-advdec"
            title={t('ov.breadth.advDec')}
            a={u.latest?.ADV ?? null}
            b={u.latest?.DEC ?? null}
            aLabel={t('ov.breadth.adv')}
            bLabel={t('ov.breadth.dec')}
            u={u}
            symbolMetric="NETADV"
            signed
          />
          {trend && trendValues.length === trend.t.length && trendValues.length > 1 ? (
            <div className="ov-trend">
              <span className="sx-hint">{t('mkt.breadth.trend')}</span>
              <LineChart
                series={[{ name: t('ov.breadth.above50'), values: trendValues }]}
                height={120}
                labelAt={(k) => dayLabel(trend.t[k])}
                format={(v) => `${fmtPrice(v, 0)}%`}
                label={t('mkt.breadth.trend')}
              />
            </div>
          ) : null}
          <Meter metric="ABOVE20" title={t('ov.breadth.above20')} u={u} bars={bars.ABOVE20} />
          <Meter metric="ABOVE50" title={t('ov.breadth.above50')} u={u} bars={bars.ABOVE50} />
          <Meter metric="ABOVE200" title={t('ov.breadth.above200')} u={u} bars={bars.ABOVE200} />
          <Split
            testId="ov-breadth-hilo"
            title={t('ov.breadth.hiLo')}
            a={u.latest?.HIGHS ?? null}
            b={u.latest?.LOWS ?? null}
            aLabel={t('ov.breadth.highs')}
            bLabel={t('ov.breadth.lows')}
            u={u}
            symbolMetric="NHNL"
            signed
          />
          <Tile
            testId="ov-breadth-MCO"
            title={t('ov.breadth.mco')}
            label={`${t('ov.breadth.mco')} ${mco === null ? '—' : fmtSigned(mco, 1)}. ${t('ov.breadth.openChart')}`}
            symbol={u.symbols?.MCO}
            asOf={staleDay(lastDay(bars.MCO), u.to)}
          >
            <span
              className={`ov-tile-num ov-num ${signClass(mco)}`}
              data-testid="ov-breadth-MCO-value"
            >
              {mco === null ? '—' : fmtSigned(mco, 1)}
            </span>
            <span className="ov-tile-spark">
              <Trace closes={mcoCloses} />
            </span>
          </Tile>
        </div>
        <Reveal open={!!series.error}>
          <ErrorBox className="ov-inline-error" message={series.error ?? ''} retry={series.retry} />
        </Reveal>
        <div className="ov-foot" data-testid="ov-breadth-foot">
          {t('ov.breadth.foot', { members: fmtInt(u.members), days: fmtInt(u.days) })}
        </div>
      </>
    );
  }

  return (
    <section className="sx-block" aria-labelledby="ov-h-breadth" data-testid="ov-breadth">
      <div className="sx-head">
        <h3 id="ov-h-breadth">{t('mkt.breadth')}</h3>
        {u ? (
          <span className="sx-hint" data-testid="ov-breadth-asof">
            {t('ov.breadth.asOf', { date: u.to })}
          </span>
        ) : null}
      </div>
      {sector ? (
        <p className="sx-hint ov-note ov-scope-note" data-testid="ov-breadth-scope">
          {t('mkt.breadth.scope', { sector })}
        </p>
      ) : null}
      {body}
    </section>
  );
}
