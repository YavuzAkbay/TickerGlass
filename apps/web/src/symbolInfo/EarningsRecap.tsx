import { useEffect, useState } from 'react';
import { feed } from '../chart/feed';
import { BriefCard, type BriefLabels } from '../ai/BriefCard';
import { useT } from '../i18n';
import { Reveal } from '../ui/Reveal';
import { eventsCache, quarterlyCache, symbolKey } from './api';
import {
  buildRecap,
  epsHistory,
  lastReport,
  type DailyBars,
  type LastReport,
  type Reaction,
} from './earningsModel';
import { changeClass, fmtSigned } from '../sidebar/format';
import { useCachedFetch } from './hooks';
import { Skeleton } from './parts';
import { Section } from './Section';

const DAY_S = 86_400;
const DAILY = { unit: 'day', count: 1 } as const;
/** Sessions of history loaded (about 20 before the report plus the reaction and drift). */
const BAR_LIMIT = 60;
/** Calendar days after the report that cover the reaction day and the 5-session drift. */
const AFTER_DAYS = 15;

interface Props {
  /** The symbol to show; null while the selection is still settling. */
  symbol: string | null;
}

/**
 * Recap of the latest earnings report: EPS against the estimate, the price reaction and an AI
 * recap. Hidden for symbols without a reported quarter (crypto, ETFs, providers without earnings).
 * Prices and statements load only once the section is open.
 */
export function EarningsRecap({ symbol }: Props) {
  const t = useT();
  const key = symbol ? symbolKey(symbol) : null;
  // Shared with the upcoming-events section, so this costs no extra request.
  const events = useCachedFetch(eventsCache, key);
  const [nowSec] = useState(() => Date.now() / 1000);
  const report = events.data ? lastReport(events.data.earnings, nowSec) : null;
  // Events arrive after the pane: the section eases in instead of pushing what follows.
  if (!key) return null;
  const timing =
    report?.timing === 'bmo'
      ? t('si.earningsBmo')
      : report?.timing === 'amc'
        ? t('si.earningsAmc')
        : t('si.earningsUnknown');
  return (
    <Reveal open={!!report}>
      {report ? (
        <Section
          id="earnings"
          title={`${t('si.earningsTitle', { date: report.date })} (${timing})`}
          testId="si-earnings"
        >
          <EarningsBody
            nowSec={nowSec}
            symbol={key}
            report={report}
            earnings={events.data?.earnings}
          />
        </Section>
      ) : null}
    </Reveal>
  );
}

type Loaded = { key: string; stock: DailyBars | null; spy: DailyBars | null };

/** Daily bars of the symbol and SPY around the report; a failed load is null (fields show n/a). */
function useRecapBars(symbol: string, report: LastReport): Loaded | null {
  const [res, setRes] = useState<Loaded | null>(null);
  const id = `${symbol}|${report.t}`;
  useEffect(() => {
    let alive = true;
    const upTo = report.t + AFTER_DAYS * DAY_S;
    const to = upTo * 1000 < Date.now() ? upTo : undefined;
    const load = (s: string): Promise<DailyBars | null> =>
      feed.getBars({ symbol: s, interval: DAILY, limit: BAR_LIMIT, ...(to ? { to } : {}) }).then(
        (r) => r.bars,
        () => null,
      );
    void Promise.all([load(symbol), symbol === 'SPY' ? Promise.resolve(null) : load('SPY')]).then(
      ([stock, spy]) => {
        if (alive) setRes({ key: id, stock, spy });
      },
    );
    return () => {
      alive = false;
    };
  }, [symbol, report.t, id]);
  return res && res.key === id ? res : null;
}

function EarningsBody({
  nowSec,
  symbol,
  report,
  earnings,
}: {
  nowSec: number;
  symbol: string;
  report: LastReport;
  earnings: Parameters<typeof epsHistory>[0];
}) {
  const bars = useRecapBars(symbol, report);
  const fundamentals = useCachedFetch(quarterlyCache, symbol);
  if (!bars || fundamentals.loading) return <Skeleton lines={3} />;

  const recap = buildRecap({
    symbol,
    earnings,
    bars: bars.stock,
    spyBars: bars.spy,
    fundamentals: fundamentals.data,
    now: nowSec,
  });
  if (!recap) return null;
  return (
    <EarningsView
      symbol={symbol}
      report={report}
      reaction={recap.reaction}
      brief={recap.brief}
      priceMissing={!bars.stock}
      spyMissing={symbol !== 'SPY' && !bars.spy}
    />
  );
}

/** The stats row and the AI card of one report (exported for tests). */
export function EarningsView({
  symbol,
  report,
  reaction: react,
  brief,
  priceMissing,
  spyMissing = false,
}: {
  symbol: string;
  report: LastReport;
  reaction: Reaction | null;
  brief: string;
  priceMissing: boolean;
  spyMissing?: boolean;
}) {
  const t = useT();
  const labels: BriefLabels = {
    title: t('si.earningsAiTitle'),
    ask: t('si.earningsAiAsk'),
    off: t('si.earningsAiOff'),
    empty: t('si.earningsAiEmpty'),
    cloud: t('si.earningsAiCloud', { connection: '{connection}' }),
    cloudUnnamed: t('si.earningsAiCloudUnnamed'),
    stale: t('si.earningsAiStale'),
    error: t('si.earningsAiError', { error: '{error}' }),
  };
  const pctChip = (label: string, v: number | null, id: string) => (
    <li key={id} className="si-chip" data-stat={id}>
      <span className="si-chip-label">{label}</span>
      <span className={`si-chip-value rs-num ${changeClass(v, 2)}`}>{fmtSigned(v, 2, '%')}</span>
    </li>
  );
  const eps = (v: number | null) => (v === null ? '—' : v.toFixed(2));
  return (
    <div className="si-earn io-enter" data-testid="si-earnings-body">
      {priceMissing ? <p className="si-empty">{t('si.earningsUnavailable')}</p> : null}
      {!priceMissing && spyMissing ? (
        <p className="si-empty">{t('si.earningsSpyUnavailable')}</p>
      ) : null}
      {react?.sessionOpen ? <p className="si-empty">{t('si.earningsIntraday')}</p> : null}
      <ul className="si-perf" data-testid="si-earnings-stats">
        <li className="si-chip" data-stat="eps">
          <span className="si-chip-label">{t('si.earningsEps')}</span>
          <span className="si-chip-value rs-num">
            {eps(report.epsActual)}
            <span className="si-when">
              {' '}
              {t('si.earningsEstimate', { value: eps(report.epsEstimate) })}
            </span>
          </span>
        </li>
        {pctChip(t('si.earningsSurprise'), report.surprisePercent, 'surprise')}
        {pctChip(t('si.earningsGap'), react?.gapPct ?? null, 'gap')}
        {pctChip(t('si.earningsDay'), react?.dayPct ?? null, 'day')}
        {pctChip(t('si.earningsVsSpy'), react?.excessPct ?? null, 'excess')}
        {pctChip(t('si.earningsDrift'), react?.drift5Pct ?? null, 'drift')}
        <li className="si-chip" data-stat="relvol">
          <span className="si-chip-label">{t('si.earningsRelVol')}</span>
          <span className="si-chip-value rs-num">
            {react?.relVolume != null ? `${react.relVolume.toFixed(1)}x` : '—'}
          </span>
        </li>
      </ul>
      <BriefCard
        brief={brief}
        resetKey={`${symbol}|${report.t}`}
        purpose="earnings"
        question={t('si.earningsAiQuestion')}
        labels={labels}
        testIdPrefix="earnings-ai"
        className="si-earn-ai"
      />
    </div>
  );
}
