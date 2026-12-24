import { X } from 'lucide-react';
import { useEffect } from 'react';
import { useStore } from 'zustand';
import type { ChartSession } from '../chart/session';
import { commands } from '../commands/registry';
import { useT } from '../i18n';
import { useChartTick } from '../sidebar/hooks';
import { setActiveChart } from '../store/chart';
import { readingAt } from './reading';
import { useSeriesSources } from './sources';
import './statistics.css';

/**
 * The card at the top-left of a chart of an official statistic: one published value (the one
 * under the crosshair, the latest otherwise), its period and its changes. A statistic has no
 * trading hours, volume or open, high and low, so the parts of the symbol card for those are
 * not here. Up and down are not coloured: neither is good or bad by itself.
 */
export function StatisticCard({ session, symbol }: { session: ChartSession; symbol: string }) {
  const t = useT();
  const { chart } = session;
  const info = useSeriesSources((s) => s.infos[symbol]);
  useEffect(() => useSeriesSources.getState().load([symbol]), [symbol]);
  const shown = useStore(session.view, (s) => s.statusLine.quoteCard);
  const interval = useStore(session.view, (s) => s.interval);
  const cross = useStore(session.info, (s) => s.crosshair?.index ?? null);
  useChartTick(chart, ['barUpdate', 'dataLoaded']);

  const name = info?.name ?? symbol;
  const setShown = (quoteCard: boolean) => {
    const view = session.view.getState();
    view.set({ statusLine: { ...view.statusLine, quoteCard } });
  };
  if (!shown)
    return (
      <button
        type="button"
        className="sc-closed"
        aria-label={t('symbolHeader.show')}
        title={t('symbolHeader.show')}
        onClick={() => setShown(true)}
      >
        {name}
      </button>
    );

  const count = chart.store.length;
  const source = info?.source;
  const reading = readingAt(
    (i) => {
      const bar = i >= 0 && i < count ? chart.store.bar(i) : null;
      return bar ? { time: bar.time, value: bar.close } : null;
    },
    cross ?? count - 1,
    {
      form: source?.form ?? 'index',
      digits: source?.decimals ?? 2,
      every: interval === '3mo' ? 'quarter' : (source?.every ?? 'month'),
    },
  );

  return (
    <div className="sc-card stat-head" role="group" aria-label={t('symbolHeader.label')}>
      <div className="sc-top">
        <button
          type="button"
          className="sh-symbol"
          aria-label={t('symbolHeader.search', { symbol: name })}
          data-tip={symbol}
          data-tip-side="bottom"
          onClick={() => {
            setActiveChart(session.id);
            commands.execute('chart.symbolSearch');
          }}
        >
          {name}
        </button>
        <button
          type="button"
          className="sc-close"
          aria-label={t('symbolHeader.hide')}
          title={t('symbolHeader.hide')}
          onClick={() => setShown(false)}
        >
          <X size={14} />
        </button>
      </div>
      {reading ? (
        <>
          <div className="sc-price">
            <span className="sh-last">{reading.value}</span>
            {reading.change ? (
              <span className="stat-change">
                <span aria-hidden>{['▼', '', '▲'][reading.change.dir + 1]}</span>{' '}
                {reading.change.text}{' '}
                <span className="stat-since">
                  {t('stats.head.since', { period: reading.change.since })}
                </span>
              </span>
            ) : null}
          </div>
          <div className="sc-stats">
            <span className="sh-stat">
              <span className="sh-stat-value">{reading.period}</span>
            </span>
            {reading.year ? (
              <span className="sh-stat" title={t('stats.head.calculated')}>
                <span className="sh-stat-label">{t('stats.head.year')}</span>
                <span className="sh-stat-value">{reading.year}</span>
              </span>
            ) : null}
            {info ? <span className="sc-source">{info.source.unit}</span> : null}
          </div>
        </>
      ) : null}
      {source?.variants.length ? (
        <div className="stat-variants" role="group" aria-label={t('stats.show')}>
          {source.variants.map((v) => (
            <button
              key={v.symbol}
              type="button"
              aria-pressed={v.symbol === symbol}
              onClick={() => {
                if (v.symbol === symbol) return;
                setActiveChart(session.id);
                commands.execute('chart.setSymbol', v.symbol);
              }}
            >
              {t(v.change ? `stats.show.${v.change}` : 'stats.show.level')}
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}
